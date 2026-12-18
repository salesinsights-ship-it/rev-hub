import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { knownEarlierMigration } from './migrate';
import { clientTls, type Db, type PoolStats } from './client';
import type { TenantDb } from './tenant';

export interface HygieneOptions {
  backupConfigured: boolean;
  encryptionConfigured: boolean;
  cronConfigured: boolean;
  deploymentTarget: 'vercel' | 'local' | 'server';
  pool?: PoolStats | null;
  migrationsDir?: string;
}

export type HygieneSeverity = 'ok' | 'warning' | 'high' | 'critical';

export interface HygieneItem {
  id: string;
  label: string;
  href?: string;
  detail?: string;
}

export interface HygieneCheck {
  key: string;
  label: string;
  category: 'integrity' | 'sync' | 'schema' | 'security';
  severity: HygieneSeverity;
  count: number;
  summary: string;
  actionHint: string;
  items?: HygieneItem[];
}

export interface HygieneMigrationRow {
  name: string;
  applied: boolean;
  checksumMatch: boolean | null;
  compatible?: boolean;
  appliedAt: string | null;
}

export interface HygieneLogEntry {
  id: string;
  source: 'integration' | 'automation' | 'email' | 'import' | 'auth';
  severity: 'warning' | 'danger';
  title: string;
  detail: string;
  at: string;
  href?: string;
}

export interface HygieneReport {
  checkedAt: string;
  overallStatus: 'healthy' | 'attention' | 'degraded';
  database: {
    connected: boolean;
    latencyMs: number;
    engine: string;
    sslActive: boolean | null;
    backendSsl: boolean | null;
    archiveMode: string | null;
    rlsPoliciesCount: number;
    missingFkIndexesCount: number;
    tableCount: number;
    pool: PoolStats | null;
    deploymentTarget: 'vercel' | 'local' | 'server';
    migrations: {
      totalFiles: number;
      appliedCount: number;
      pendingCount: number;
      mismatchCount: number;
      latestAppliedAt: string | null;
      items: HygieneMigrationRow[];
    };
  };
  security: {
    encryptionConfigured: boolean;
    cronConfigured: boolean;
    tenantIsolation: 'app_enforced';
  };
  backup: {
    endpointConfigured: boolean;
    lastVerifiedBackupAt: string | null;
    lastRestoreTestStatus: string;
    pitrStatus: string;
    caveats: string[];
  };
  counts: {
    contacts: number;
    leads: number;
    deals: number;
    dealLineItems: number;
    schoolBranches: number;
    schoolGroups: number;
    activities: number;
    users: number;
    emailAccounts: number;
    customIntegrations: number;
  };
  checks: HygieneCheck[];
  logs: HygieneLogEntry[];
}

/** Strips URLs, bearer tokens, sealed envelopes, and connection strings from log messages. */
export function redactOperationalText(raw: string | null | undefined, maxLen = 220): string {
  if (!raw) return 'No detail recorded';
  const cleaned = raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[redacted]')
    .replace(/https?:\/\/[^\s'"]+/gi, '[redacted-url]')
    .replace(/[^\s@]+@[^\s@]+/g, '[redacted-email]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bv1\.[a-f0-9]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-secret]')
    .replace(/(password|secret|token|key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

const n = (v: unknown): number => Number(v ?? 0) || 0;

function inspectMigrationFiles(dir: string): { name: string; checksum: string }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort()
    .map((name) => {
      const body = readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n');
      return { name, checksum: createHash('sha256').update(body).digest('hex') };
    });
}

/**
 * Collects verified read-only database health, migration parity, org-scoped data integrity,
 * backup readiness, and masked operational logs. Executes inside a READ ONLY transaction with
 * a bounded local statement timeout so nothing can modify production data or lock tables.
 */
export async function getDatabaseHygieneReport(t: TenantDb, db: Db, opts: HygieneOptions): Promise<HygieneReport> {
  const started = Date.now();
  const checkedAt = new Date().toISOString();
  const migrationsDir = opts.migrationsDir ?? join(__dirname, '..', 'migrations');

  return t.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`);
    await tx.execute(sql`SET LOCAL statement_timeout = '5000'`);

    const orgId = t.orgId;

    // 1. Lightweight engine & security metadata (no credentials, hosts, or DSNs exposed)
    const metaRes = await tx.execute(sql`
      SELECT
        'PostgreSQL ' || split_part(current_setting('server_version'), ' ', 1) AS engine,
        EXISTS (SELECT FROM pg_attribute WHERE attrelid = to_regclass('public.deal_line_items')
          AND attname = 'deleted_at' AND NOT attisdropped AND NOT attnotnull
          AND format_type(atttypid, atttypmod) = 'timestamp(3) with time zone') AS has_deleted_at,
        (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl_active,
        current_setting('archive_mode', true) AS archive_mode,
        (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS table_count,
        (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public') AS rls_policies,
        (
          SELECT count(*)::int
          FROM pg_constraint c
          WHERE c.contype = 'f'
            AND c.connamespace = 'public'::regnamespace
            AND NOT EXISTS (
              SELECT 1 FROM pg_index i
              WHERE i.indrelid = c.conrelid
                AND i.indisvalid
                AND i.indpred IS NULL AND i.indnkeyatts >= cardinality(c.conkey)
                AND (i.indkey::smallint[])[0:cardinality(c.conkey)-1] @> c.conkey
            )
        ) AS missing_fk_indexes
    `);
    const meta = (metaRes.rows[0] ?? {}) as Record<string, unknown>;

    // 2. Migration parity
    const appliedRes = await tx.execute(sql`SELECT name, checksum, applied_at FROM schema_migrations ORDER BY name`);
    const appliedMap = new Map<string, { checksum: string; appliedAt: string | null }>();
    let latestAppliedAt: string | null = null;
    for (const r of appliedRes.rows as Record<string, unknown>[]) {
      const iso = r.applied_at ? new Date(String(r.applied_at)).toISOString() : null;
      appliedMap.set(String(r.name), { checksum: String(r.checksum ?? ''), appliedAt: iso });
      if (iso && (!latestAppliedAt || iso > latestAppliedAt)) latestAppliedAt = iso;
    }
    const diskFiles = inspectMigrationFiles(migrationsDir);
    const migrationRows: HygieneMigrationRow[] = diskFiles.length
      ? diskFiles.map((f) => {
          const hit = appliedMap.get(f.name);
          return {
            name: f.name,
            applied: Boolean(hit),
            checksumMatch: hit ? hit.checksum === f.checksum : null,
            compatible: !!hit && meta.has_deleted_at === true && knownEarlierMigration(f.name, hit.checksum, f.checksum),
            appliedAt: hit?.appliedAt ?? null,
          };
        })
      : [...appliedMap.entries()].map(([name, hit]) => ({
          name,
          applied: true,
          checksumMatch: null,
          appliedAt: hit.appliedAt,
        }));
    if (diskFiles.length) {
      const names = new Set(diskFiles.map(f => f.name));
      for (const [name, hit] of appliedMap) if (!names.has(name)) {
        migrationRows.push({ name, applied: true, checksumMatch: null, appliedAt: hit.appliedAt });
      }
    }
    const unchecked = migrationRows.filter(m => m.applied && m.checksumMatch === null).length;
    const compatible = migrationRows.filter(m => m.compatible).length;
    const pendingCount = migrationRows.filter((m) => !m.applied).length;
    const mismatchCount = migrationRows.filter((m) => m.applied && m.checksumMatch === false && !m.compatible).length;

    // 3. Exact org-scoped table counts
    const countsRes = await tx.execute(sql`
      SELECT
        (SELECT count(*)::int FROM contacts WHERE org_id = ${orgId} AND deleted_at IS NULL) AS contacts,
        (SELECT count(*)::int FROM leads WHERE org_id = ${orgId} AND deleted_at IS NULL) AS leads,
        (SELECT count(*)::int FROM deals WHERE org_id = ${orgId} AND deleted_at IS NULL) AS deals,
        (SELECT count(*)::int FROM deal_line_items WHERE org_id = ${orgId} AND deleted_at IS NULL) AS deal_line_items,
        (SELECT count(*)::int FROM school_branches WHERE org_id = ${orgId} AND deleted_at IS NULL) AS school_branches,
        (SELECT count(*)::int FROM school_groups WHERE org_id = ${orgId} AND deleted_at IS NULL) AS school_groups,
        (SELECT count(*)::int FROM activities WHERE org_id = ${orgId} AND deleted_at IS NULL) AS activities,
        (SELECT count(*)::int FROM users WHERE org_id = ${orgId}) AS users,
        (SELECT count(*)::int FROM email_accounts WHERE org_id = ${orgId} AND deleted_at IS NULL) AS email_accounts,
        (SELECT count(*)::int FROM custom_integrations WHERE org_id = ${orgId}) AS custom_integrations
    `);
    const c = (countsRes.rows[0] ?? {}) as Record<string, unknown>;
    const counts = {
      contacts: n(c.contacts),
      leads: n(c.leads),
      deals: n(c.deals),
      dealLineItems: n(c.deal_line_items),
      schoolBranches: n(c.school_branches),
      schoolGroups: n(c.school_groups),
      activities: n(c.activities),
      users: n(c.users),
      emailAccounts: n(c.email_accounts),
      customIntegrations: n(c.custom_integrations),
    };

    // 4. Org-scoped referential integrity, duplicate rules, sync & completeness checks
    const integRes = await tx.execute(sql`
      SELECT
        (SELECT count(*)::int FROM leads l
          WHERE l.org_id = ${orgId} AND l.deleted_at IS NULL
            AND ((l.contact_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contacts x WHERE x.org_id = ${orgId} AND x.id = l.contact_id AND x.deleted_at IS NULL))
              OR (l.branch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM school_branches b WHERE b.org_id = ${orgId} AND b.id = l.branch_id AND b.deleted_at IS NULL)))
        ) AS orphan_leads,
        (SELECT count(*)::int FROM contacts x
          WHERE x.org_id = ${orgId} AND x.deleted_at IS NULL AND x.primary_branch_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM school_branches b WHERE b.org_id = ${orgId} AND b.id = x.primary_branch_id AND b.deleted_at IS NULL)
        ) AS orphan_contacts,
        (SELECT count(*)::int FROM school_branches b
          WHERE b.org_id = ${orgId} AND b.deleted_at IS NULL AND b.school_group_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM school_groups g WHERE g.org_id = ${orgId} AND g.id = b.school_group_id AND g.deleted_at IS NULL)
        ) AS orphan_branches,
        (SELECT count(*)::int FROM deal_line_items li
          WHERE li.org_id = ${orgId} AND li.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.org_id = ${orgId} AND d.id = li.deal_id AND d.deleted_at IS NULL)
        ) AS orphan_line_items,
        (SELECT count(*)::int FROM (
          SELECT lower(email) FROM contacts
          WHERE org_id = ${orgId} AND deleted_at IS NULL AND email IS NOT NULL AND btrim(email::text) <> ''
          GROUP BY lower(email) HAVING count(*) > 1
        ) s) AS dup_email_groups,
        (SELECT count(*)::int FROM (
          SELECT k FROM (
            SELECT coalesce(nullif(mobile_e164, ''), nullif(phone_e164, '')) AS k FROM contacts
            WHERE org_id = ${orgId} AND deleted_at IS NULL
          ) p WHERE k IS NOT NULL GROUP BY k HAVING count(*) > 1
        ) s) AS dup_phone_groups,
        (SELECT count(*)::int FROM contacts x
          WHERE x.org_id = ${orgId} AND x.deleted_at IS NULL
            AND coalesce(nullif(btrim(x.first_name), ''), nullif(btrim(x.last_name), ''), nullif(btrim(x.email::text), ''), nullif(btrim(x.mobile_e164), ''), nullif(btrim(x.phone_e164), '')) IS NULL
        ) AS contacts_missing_identity,
        (SELECT count(*)::int FROM deals d
          JOIN pipeline_stages ps ON ps.org_id = d.org_id AND ps.id = d.stage_id
          WHERE d.org_id = ${orgId} AND d.deleted_at IS NULL AND ps.state = 'won' AND (d.amount IS NULL OR d.close_date IS NULL)
        ) AS won_deals_incomplete,
        (SELECT count(*)::int FROM deals d
          JOIN pipeline_stages ps ON ps.org_id = d.org_id AND ps.id = d.stage_id
          WHERE d.org_id = ${orgId} AND d.deleted_at IS NULL AND ps.state = 'open' AND d.close_date IS NULL
        ) AS open_deals_no_close_date,
        (SELECT count(*)::int FROM outbox_events WHERE org_id = ${orgId} AND processed_at IS NULL AND created_at < now() - interval '5 minutes') AS stalled_outbox,
        (SELECT count(*)::int FROM integration_jobs WHERE org_id = ${orgId} AND (status IN ('retrying', 'dead')
          OR (status = 'running' AND (locked_until IS NULL OR locked_until < now()))
          OR (status = 'pending' AND run_at < now() - interval '5 minutes'))) AS failing_jobs,
        (SELECT count(*)::int FROM integration_executions WHERE org_id = ${orgId} AND status = 'failed' AND created_at >= now() - interval '30 days') AS failed_integrations,
        (SELECT count(*)::int FROM email_messages WHERE org_id = ${orgId} AND status = 'failed' AND created_at >= now() - interval '30 days') AS failed_emails,
        (SELECT count(*)::int FROM automation_executions WHERE org_id = ${orgId} AND status = 'failed' AND created_at >= now() - interval '30 days') AS failed_automations,
        (SELECT count(*)::int FROM imports WHERE org_id = ${orgId} AND ((status = 'failed' AND created_at >= now() - interval '30 days') OR (status = 'running' AND created_at < now() - interval '15 minutes'))) AS failed_imports,
        (SELECT count(*)::int FROM email_accounts WHERE org_id = ${orgId} AND deleted_at IS NULL AND (status = 'error' OR last_error IS NOT NULL)) AS unhealthy_mailboxes
    `);
    const q = (integRes.rows[0] ?? {}) as Record<string, unknown>;

    // Bounded sample items for actionable drill-down (up to 4 per relationship type)
    const orphanCount = n(q.orphan_leads) + n(q.orphan_contacts) + n(q.orphan_branches) + n(q.orphan_line_items);
    const orphanItems: HygieneItem[] = [];
    if (orphanCount > 0) {
      const sampleOrphans = await tx.execute(sql`
        (SELECT id, 'Review lead' AS label, '/records/leads/' || id AS href, 'Lead references deleted/missing contact or branch' AS detail
          FROM leads l WHERE l.org_id = ${orgId} AND l.deleted_at IS NULL
            AND ((l.contact_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contacts x WHERE x.org_id = ${orgId} AND x.id = l.contact_id AND x.deleted_at IS NULL))
              OR (l.branch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM school_branches b WHERE b.org_id = ${orgId} AND b.id = l.branch_id AND b.deleted_at IS NULL)))
          LIMIT 4)
        UNION ALL
        (SELECT id, 'Review contact' AS label, '/records/contacts/' || id AS href, 'Contact primary branch deleted/missing' AS detail
          FROM contacts x WHERE x.org_id = ${orgId} AND x.deleted_at IS NULL AND x.primary_branch_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM school_branches b WHERE b.org_id = ${orgId} AND b.id = x.primary_branch_id AND b.deleted_at IS NULL)
          LIMIT 4)
        UNION ALL
        (SELECT id, 'Review branch', '/records/school-branches/' || id, 'Group deleted or missing'
          FROM school_branches b WHERE b.org_id = ${orgId} AND b.deleted_at IS NULL AND b.school_group_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM school_groups g WHERE g.org_id = ${orgId} AND g.id = b.school_group_id AND g.deleted_at IS NULL)
          LIMIT 4)
        UNION ALL
        (SELECT id, 'Review line item', NULL, 'Deal deleted or missing'
          FROM deal_line_items li WHERE li.org_id = ${orgId} AND li.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.org_id = ${orgId} AND d.id = li.deal_id AND d.deleted_at IS NULL)
          LIMIT 4)
      `);
      for (const r of sampleOrphans.rows as Record<string, unknown>[]) {
        orphanItems.push({ id: String(r.id), label: String(r.label), href: r.href ? String(r.href) : undefined, detail: String(r.detail) });
      }
    }

    const dupTotal = n(q.dup_email_groups) + n(q.dup_phone_groups);
    const dupItems: HygieneItem[] = [];
    if (dupTotal > 0) {
      const sampleDups = await tx.execute(sql`
        (SELECT min(id::text) AS sample_id, count(*)::int AS cnt, 'email' AS kind
          FROM contacts WHERE org_id = ${orgId} AND deleted_at IS NULL AND email IS NOT NULL AND btrim(email::text) <> ''
          GROUP BY lower(email) HAVING count(*) > 1 ORDER BY cnt DESC LIMIT 4)
        UNION ALL
        (SELECT min(id::text) AS sample_id, count(*)::int AS cnt, 'phone' AS kind
          FROM (
            SELECT id, coalesce(nullif(mobile_e164, ''), nullif(phone_e164, '')) AS k
            FROM contacts WHERE org_id = ${orgId} AND deleted_at IS NULL
          ) p WHERE k IS NOT NULL GROUP BY k HAVING count(*) > 1 ORDER BY cnt DESC LIMIT 4)
      `);
      for (const r of sampleDups.rows as Record<string, unknown>[]) {
        dupItems.push({
          id: `${String(r.kind)}:${String(r.sample_id)}`,
          label: `Review one of ${n(r.cnt)} records`,
          href: `/records/contacts/${String(r.sample_id)}`,
          detail: `Shared ${String(r.kind)}`,
        });
      }
    }

    const missingFkCount = n(meta.missing_fk_indexes);
    const checks: HygieneCheck[] = [
      {
        key: 'migrations',
        label: 'Schema migration parity',
        category: 'schema',
        severity: mismatchCount > 0 ? 'critical' : pendingCount > 0 ? 'high' : unchecked || !diskFiles.length ? 'warning' : 'ok',
        count: pendingCount + mismatchCount + unchecked,
        summary: mismatchCount > 0
          ? `${mismatchCount} applied migration(s) differ from SQL files on disk.`
          : pendingCount > 0
            ? `${pendingCount} migration file(s) not yet applied to this database.`
            : unchecked || !diskFiles.length
              ? `${unchecked} recorded migrations could not be compared with repository SQL.`
              : `${appliedMap.size - compatible} exact checksums · ${compatible} documented earlier versions with validated schema.`,
        actionHint: 'Compare the migration list with Git history and the deployed SQL files. Preserve applied checksums.',
      },
      {
        key: 'orphans',
        label: 'Orphaned record relationships',
        category: 'integrity',
        severity: orphanCount > 0 ? 'high' : 'ok',
        count: orphanCount,
        summary: orphanCount > 0
          ? `${orphanCount} active record(s) reference missing or deleted parent records.`
          : 'All leads, contacts, branches, and deal line items link to active targets.',
        actionHint: orphanCount > 0 ? 'Open affected records and relink or restore referenced records.' : 'No action required.',
        items: orphanItems,
      },
      {
        key: 'duplicates',
        label: 'Duplicate contact candidates',
        category: 'integrity',
        severity: dupTotal > 0 ? 'warning' : 'ok',
        count: dupTotal,
        summary: dupTotal > 0
          ? `${n(q.dup_email_groups)} duplicate email group(s) and ${n(q.dup_phone_groups)} duplicate phone group(s) detected.`
          : 'No duplicate active contacts sharing email or phone numbers.',
        actionHint: dupTotal > 0 ? 'Review matching contacts before merging or editing.' : 'No duplicate groups detected.',
        items: dupItems,
      },
      {
        key: 'contacts_identity',
        label: 'Contacts missing all primary identifiers',
        category: 'integrity',
        severity: n(q.contacts_missing_identity) > 0 ? 'warning' : 'ok',
        count: n(q.contacts_missing_identity),
        summary: n(q.contacts_missing_identity) > 0
          ? `${n(q.contacts_missing_identity)} contact(s) have no name, email, phone, or mobile.`
          : 'Every active contact has at least a name, email, or phone.',
        actionHint: n(q.contacts_missing_identity) > 0 ? 'Review blank contact records created without identifying details.' : 'Optional fields are not flagged.',
      },
      {
        key: 'won_deals',
        label: 'Closed-won deals missing amount or close date',
        category: 'integrity',
        severity: n(q.won_deals_incomplete) > 0 ? 'warning' : 'ok',
        count: n(q.won_deals_incomplete),
        summary: n(q.won_deals_incomplete) > 0
          ? `${n(q.won_deals_incomplete)} Closed-won deal(s) are missing an amount or close date (plus ${n(q.open_deals_no_close_date)} open deals without close dates).`
          : n(q.open_deals_no_close_date) > 0
            ? `All closed-won deals are complete. ${n(q.open_deals_no_close_date)} open deal(s) do not have expected close dates yet.`
            : 'Deal revenue and close-date fields are consistent.',
        actionHint: 'Open affected deals on the Deals board or Forecast page to fill missing revenue dates.',
      },
      {
        key: 'async_queues',
        label: 'Failed integrations, emails & outbox backlog',
        category: 'sync',
        severity: n(q.stalled_outbox) + n(q.failing_jobs) + n(q.unhealthy_mailboxes) > 0
          ? 'high'
          : n(q.failed_integrations) + n(q.failed_emails) + n(q.failed_automations) + n(q.failed_imports) > 0
            ? 'warning'
            : 'ok',
        count: n(q.stalled_outbox) + n(q.failing_jobs) + n(q.failed_integrations) + n(q.failed_emails) + n(q.failed_automations) + n(q.failed_imports) + n(q.unhealthy_mailboxes),
        summary: `Mailbox errors: ${n(q.unhealthy_mailboxes)} · Stalled outbox: ${n(q.stalled_outbox)} · Retrying, dead or overdue jobs: ${n(q.failing_jobs)} · Failed 30d (integrations ${n(q.failed_integrations)}, emails ${n(q.failed_emails)}, automations ${n(q.failed_automations)}, imports ${n(q.failed_imports)})`,
        actionHint: 'Review the failed events and worker schedule. Confirm the external result before retrying a job. Historical failures remain for 30 days.',
      },
      {
        key: 'fk_indexes',
        label: 'Foreign-key index coverage',
        category: 'schema',
        severity: missingFkCount > 0 ? 'warning' : 'ok',
        count: missingFkCount,
        summary: `${missingFkCount} public foreign-key constraint(s) do not have a leading index covering all key columns (partial indexes excluded).`,
        actionHint: 'Review query plans for slow joins and parent updates before adding indexes.',
      },
      {
        key: 'backup_security',
        label: 'Backup & credential encryption readiness',
        category: 'security',
        severity: !opts.backupConfigured || !opts.encryptionConfigured ? 'high' : 'ok',
        count: (!opts.backupConfigured ? 1 : 0) + (!opts.encryptionConfigured ? 1 : 0),
        summary: `Backup key: ${opts.backupConfigured ? 'Configured' : 'Not configured'} · Encryption key: ${opts.encryptionConfigured ? 'Configured' : 'Not configured'}`,
        actionHint: 'Verify BACKUP_KEY (>=32 chars) and INTEGRATIONS_ENCRYPTION_KEY (>=32 chars) in server environment variables.',
      },
    ];

    const sslActive = clientTls(db);
    checks.push({
      key: 'transport', category: 'security', label: 'Application database transport',
      severity: sslActive === true ? 'ok' : sslActive === false && opts.deploymentTarget !== 'local' ? 'critical' : 'warning',
      count: sslActive === true ? 0 : 1,
      summary: sslActive === true ? 'Driver verified the TLS certificate.' : sslActive === false ? 'Driver socket is unencrypted.' : 'Driver transport is unknown.',
      actionHint: 'Use certificate-validated TLS for the application connection. Check the proxy to database hop separately.',
    }, {
      key: 'scheduler', category: 'sync', label: 'Integration scheduler configuration',
      severity: opts.deploymentTarget === 'vercel' && !opts.cronConfigured ? 'high' : 'ok',
      count: opts.deploymentTarget === 'vercel' && !opts.cronConfigured ? 1 : 0,
      summary: opts.deploymentTarget !== 'vercel' ? 'Vercel schedule does not apply here.' : opts.cronConfigured ? 'Cron secret configured. Execution history is external.' : 'Cron secret missing.',
      actionHint: 'Check the last completed worker invocation and Apps Script triggers separately.',
    }, {
      key: 'recovery', category: 'security', label: 'Recovery evidence', severity: 'warning', count: 1,
      summary: 'No verified backup receipt or restore drill is connected to this report.',
      actionHint: 'Check the Drive export log and checksum, provider retention and isolated restore results.',
    });

    // 5. Masked operational error logs (latest 30 across org sources, read-only)
    const logRes = await tx.execute(sql`
      SELECT id::text, source, severity, title, detail, at, href FROM (
        SELECT
          id::text AS id,
          'integration'::text AS source,
          'danger'::text AS severity,
          coalesce(event_type, 'Integration error') AS title,
          coalesce(error, 'HTTP ' || coalesce(response_status::text, 'error')) AS detail,
          created_at AS at,
          '/settings/integrations/' || integration_id AS href
        FROM integration_executions
        WHERE org_id = ${orgId} AND status = 'failed'

        UNION ALL

        SELECT
          id::text AS id,
          'automation'::text AS source,
          'warning'::text AS severity,
          rule_key AS title,
          coalesce(error, 'Rule execution failed') AS detail,
          created_at AS at,
          '/records/' || CASE object_type WHEN 'school_branch' THEN 'school-branches' WHEN 'school_group' THEN 'school-groups' ELSE object_type || 's' END || '/' || record_id AS href
        FROM automation_executions
        WHERE org_id = ${orgId} AND status = 'failed'

        UNION ALL

        SELECT
          id::text AS id,
          'email'::text AS source,
          'danger'::text AS severity,
          'Email delivery failed'::text AS title,
          coalesce(error, 'SMTP delivery failed') AS detail,
          created_at AS at,
          '/email/sent'::text AS href
        FROM email_messages
        WHERE org_id = ${orgId} AND status = 'failed'

        UNION ALL

        SELECT
          id::text AS id,
          'import'::text AS source,
          'warning'::text AS severity,
          'CSV import failed' AS title,
          status || ' (' || rows_failed::text || ' row error(s))' AS detail,
          created_at AS at,
          '/import'::text AS href
        FROM imports
        WHERE org_id = ${orgId} AND status = 'failed'

        UNION ALL

        SELECT
          id::text AS id,
          'auth'::text AS source,
          'warning'::text AS severity,
          'Failed sign-in attempt'::text AS title,
          'Account hidden' AS detail,
          at AS at,
          '/settings/users'::text AS href
        FROM login_events
        WHERE org_id = ${orgId} AND success = false
      ) logs
      ORDER BY at DESC
      LIMIT 30
    `);

    const logs: HygieneLogEntry[] = (logRes.rows as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      source: r.source as HygieneLogEntry['source'],
      severity: r.severity as HygieneLogEntry['severity'],
      title: redactOperationalText(String(r.title ?? 'Event')),
      detail: redactOperationalText(r.detail ? String(r.detail) : null),
      at: new Date(String(r.at)).toISOString(),
      href: r.href ? String(r.href) : undefined,
    }));

    const archiveMode = meta.archive_mode ? String(meta.archive_mode) : null;
    const backendSsl = meta.ssl_active === true ? true : meta.ssl_active === false ? false : null;
    const hasCritical = checks.some((ch) => ch.severity === 'critical');
    const hasHigh = checks.some((ch) => ch.severity === 'high');
    const hasWarning = checks.some((ch) => ch.severity === 'warning');

    return {
      checkedAt,
      overallStatus: hasCritical || hasHigh ? 'degraded' : hasWarning ? 'attention' : 'healthy',
      database: {
        connected: true,
        latencyMs: Date.now() - started,
        engine: meta.engine ? String(meta.engine) : 'PostgreSQL',
        sslActive, backendSsl,
        archiveMode,
        rlsPoliciesCount: n(meta.rls_policies),
        missingFkIndexesCount: missingFkCount,
        tableCount: n(meta.table_count),
        pool: opts.pool ?? null,
        deploymentTarget: opts.deploymentTarget,
        migrations: {
          totalFiles: diskFiles.length,
          appliedCount: appliedMap.size,
          pendingCount,
          mismatchCount,
          latestAppliedAt,
          items: migrationRows,
        },
      },
      security: {
        encryptionConfigured: opts.encryptionConfigured,
        cronConfigured: opts.cronConfigured,
        tenantIsolation: 'app_enforced',
      },
      backup: {
        endpointConfigured: opts.backupConfigured,
        lastVerifiedBackupAt: null,
        lastRestoreTestStatus: 'No restore drill evidence connected',
        pitrStatus: 'Unknown. Confirm the restore window with the database provider.',
        caveats: [
          'Export backups skip active auth sessions and redact scrypt passwords, OAuth tokens, API key hashes, and encrypted mailbox/integration secrets.',
          'After a JSON export restore, issue temporary passwords and re-enter mailbox and integration secrets.',
          opts.deploymentTarget === 'local'
            ? 'Local PostgreSQL has no scheduled off-machine backup unless you run pg_dump or configure external storage.'
            : 'Verify Google Apps Script CRM_ADDRESS matches your production URL and run an isolated restore drill quarterly.',
        ],
      },
      counts,
      checks,
      logs,
    };
  });
}
