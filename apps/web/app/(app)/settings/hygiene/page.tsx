'use client';
import './hygiene.css';
import { ColoredSelect } from '@/components/colored-select';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isAdminRole, useMe } from '@/components/lookups';
import { Alert, Badge, Button, Card, Dialog, EmptyState, PageHeader, Skeleton, SkeletonRows, type Tone } from '@/components/ui';
import { api } from '@/lib/client';
import { when } from '@/lib/objects';

interface HygieneItem { id: string; label: string; href?: string; detail?: string }
interface HygieneCheck {
  key: string;
  label: string;
  category: 'integrity' | 'sync' | 'schema' | 'security';
  severity: 'ok' | 'warning' | 'high' | 'critical';
  count: number;
  summary: string;
  actionHint: string;
  items?: HygieneItem[];
}
interface HygieneMigrationRow { name: string; applied: boolean; checksumMatch: boolean | null; compatible?: boolean; appliedAt: string | null }
interface HygieneLogEntry {
  id: string;
  source: 'integration' | 'automation' | 'email' | 'import' | 'auth';
  severity: 'warning' | 'danger';
  title: string;
  detail: string;
  at: string;
  href?: string;
}
interface HygieneReport {
  checkedAt: string;
  overallStatus: 'healthy' | 'attention' | 'degraded';
  database: {
    connected: boolean;
    latencyMs: number;
    engine: string;
    sslActive: boolean | null;
    backendSsl?: boolean | null;
    archiveMode: string | null;
    rlsPoliciesCount: number;
    missingFkIndexesCount: number;
    tableCount: number;
    pool: { total: number; idle: number; waiting: number } | null;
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
  security: { encryptionConfigured: boolean; cronConfigured: boolean; tenantIsolation: 'app_enforced' };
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
interface ReadinessPing { ok: boolean; db: boolean; latencyMs: number | null; checkedAt: string }

const severityTone = (s: HygieneCheck['severity']): Tone =>
  s === 'ok' ? 'success' : s === 'warning' ? 'warning' : 'danger';

const severityLabel = (s: HygieneCheck['severity']) =>
  s === 'ok' ? 'Passing' : s === 'warning' ? 'Warning' : s === 'high' ? 'High' : 'Critical';

const statusTone = (s: HygieneReport['overallStatus']): Tone =>
  s === 'healthy' ? 'success' : s === 'attention' ? 'warning' : 'danger';

const statusLabel = (s: HygieneReport['overallStatus']) =>
  s === 'healthy' ? 'Healthy' : s === 'attention' ? 'Needs attention' : 'Action required';

const targetLabel = (t: HygieneReport['database']['deploymentTarget']) =>
  t === 'vercel' ? 'Vercel + Cloud Postgres' : t === 'local' ? 'Local Windows Server' : 'Self-Hosted Server';

/** Admin-only Database Health, Data Integrity, Backup Readiness & CRM Hygiene operational dashboard. */
export default function HygienePage() {
  const me = useMe();
  const [report, setReport] = useState<HygieneReport | null>(null);
  const [ping, setPing] = useState<ReadinessPing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [category, setCategory] = useState<'all' | HygieneCheck['category']>('all');
  const [checkSeverity, setCheckSeverity] = useState<'all' | HygieneCheck['severity']>('all');
  const [checkResolution, setCheckResolution] = useState<'all' | 'unresolved' | 'passing'>('all');
  const [checkQuery, setCheckQuery] = useState('');
  const [logSource, setLogSource] = useState<'all' | HygieneLogEntry['source']>('all');
  const [logSeverity, setLogSeverity] = useState<'all' | HygieneLogEntry['severity']>('all');
  const [logWindowDays, setLogWindowDays] = useState<string>('all');
  const [logQuery, setLogQuery] = useState('');
  const [selectedCheck, setSelectedCheck] = useState<HygieneCheck | null>(null);
  const [showMigrations, setShowMigrations] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [h, r] = await Promise.all([
        api<HygieneReport>('GET', '/hygiene'),
        fetch('/api/health/ready', { credentials: 'same-origin' })
          .then((res) => res.json() as Promise<ReadinessPing>)
          .catch(() => null),
      ]);
      setReport(h);
      setPing(r);
    } catch (e) {
      setReport(null); setPing(null);
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (me && isAdminRole(me.role)) void load();
  }, [me, load]);

  const filteredChecks = useMemo(() => {
    if (!report) return [];
    const term = checkQuery.trim().toLowerCase();
    return report.checks.filter((c) => {
      if (category !== 'all' && c.category !== category) return false;
      if (checkSeverity !== 'all' && c.severity !== checkSeverity) return false;
      if (checkResolution === 'unresolved' && c.severity === 'ok') return false;
      if (checkResolution === 'passing' && c.severity !== 'ok') return false;
      if (term && !c.label.toLowerCase().includes(term) && !c.summary.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [report, category, checkSeverity, checkResolution, checkQuery]);

  const filteredLogs = useMemo(() => {
    if (!report) return [];
    const term = logQuery.trim().toLowerCase();
    const cutoff = logWindowDays === 'all' ? 0 : Date.now() - Number(logWindowDays) * 86_400_000;
    return report.logs.filter((l) => {
      if (logSource !== 'all' && l.source !== logSource) return false;
      if (logSeverity !== 'all' && l.severity !== logSeverity) return false;
      if (cutoff && new Date(l.at).getTime() < cutoff) return false;
      if (!term) return true;
      return l.title.toLowerCase().includes(term) || l.detail.toLowerCase().includes(term) || l.source.toLowerCase().includes(term);
    });
  }, [report, logSource, logSeverity, logWindowDays, logQuery]);

  if (me && !isAdminRole(me.role)) {
    return (
      <Card>
        <EmptyState icon="shield" title="Only CRM admins can view database health and hygiene">
          Ask a Super Admin or Org Admin if you need to check database readiness or integration failures.
        </EmptyState>
      </Card>
    );
  }

  const totalBusinessRecords = report
    ? report.counts.contacts + report.counts.leads + report.counts.deals + report.counts.schoolBranches + report.counts.schoolGroups
    : 0;
  const issueChecks = report ? report.checks.filter((c) => c.severity !== 'ok').length : 0;

  return (
    <div className="hygiene-page">
      <PageHeader
        title="Database health & CRM hygiene"
        description="Read-only verification of PostgreSQL connectivity, schema migrations, record integrity, backup readiness, and masked operational failures."
        actions={
          <>
            {loading ? <Badge tone="info">Checking…</Badge> : report && (
              <Badge tone={statusTone(report.overallStatus)}>{statusLabel(report.overallStatus)}</Badge>
            )}
            <Button variant="primary" icon="refresh" loading={loading} onClick={() => void load()}>
              Run health check
            </Button>
          </>
        }
      />

      {error && <Alert onRetry={() => void load()}>{error}</Alert>}

      {!report && !error && (
        <div className="stat-row">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="stat">
              <Skeleton width="55%" height={14} />
              <Skeleton width="75%" height={26} />
            </div>
          ))}
        </div>
      )}

      {report && (
        <>
          <div className="stat-row">
            <div className="stat">
              <span className="label">Database connection</span>
              <span className="value">{ping && !ping.db ? 'Readiness failed' : report.database.connected ? 'Connected' : 'Unavailable'}</span>
              <span className="sub">
                {report.database.engine} · Report {report.database.latencyMs}ms
                {ping?.ok && ping.db ? ` · Readiness ${ping.latencyMs ?? '—'} ms` : ''}
              </span>
            </div>
            <div className="stat">
              <span className="label">Schema migrations</span>
              <span className={`value${report.database.migrations.pendingCount || report.database.migrations.mismatchCount ? ' alert' : ''}`}>
                {report.database.migrations.totalFiles ? report.database.migrations.appliedCount + ' / ' + report.database.migrations.totalFiles + ' applied' : 'SQL unavailable'}
              </span>
              <span className="sub">
                {!report.database.migrations.totalFiles ? 'Checksums unavailable' : report.database.migrations.mismatchCount > 0
                  ? `${report.database.migrations.mismatchCount} checksum mismatch`
                  : `${report.database.tableCount} tables · ${report.database.missingFkIndexesCount} FKs unindexed`}
              </span>
            </div>
            <div className="stat">
              <span className="label">Health checks</span>
              <span className={`value${issueChecks > 0 ? ' alert' : ''}`}>
                {issueChecks === 0 ? `${report.checks.length} / ${report.checks.length} passing` : `${issueChecks} check${issueChecks === 1 ? '' : 's'} flagged`}
              </span>
              <span className="sub">
                {totalBusinessRecords.toLocaleString()} core records · Checked {when(report.checkedAt, true)}
              </span>
            </div>
            <div className="stat">
              <span className="label">Verified backup status</span>
              <span className="value">{report.backup.lastVerifiedBackupAt ? when(report.backup.lastVerifiedBackupAt, true) : 'Unverified'}</span>
              <span className="sub">
                Export key: {report.backup.endpointConfigured ? 'Configured' : 'Not configured'} · PITR: {report.backup.pitrStatus}
              </span>
            </div>
          </div>

          <div className="home-grid">
            <Card title="Database & security overview">
              <dl className="props">
                <div><dt>Runtime environment</dt><dd>{targetLabel(report.database.deploymentTarget)}</dd></div>
                <div>
                  <dt>Database readiness</dt>
                  <dd>{ping ? <Badge tone={ping.db && ping.ok ? 'success' : 'danger'}>{ping.db && ping.ok ? 'Ready' : 'Failed'}</Badge> : <Badge tone="neutral">Unknown</Badge>}</dd>
                </div>
                <div>
                  <dt>API to database TLS</dt>
                  <dd>
                    {report.database.sslActive === true
                      ? <Badge tone="success">Certificate verified</Badge>
                      : report.database.sslActive === false
                        ? <Badge tone={report.database.deploymentTarget === 'local' ? 'warning' : 'danger'}>Unencrypted</Badge>
                        : <Badge tone="neutral">Unknown</Badge>}
                  </dd>
                </div>
                <div>
                  <dt>PostgreSQL server hop</dt>
                  <dd>{report.database.backendSsl == null ? 'Unknown' : report.database.backendSsl ? 'TLS active' : 'No TLS seen by PostgreSQL. Check the pooler or proxy.'}</dd>
                </div>
                <div>
                  <dt>Connection pool</dt>
                  <dd>
                    {report.database.pool
                      ? `${report.database.pool.total} open · ${report.database.pool.idle} idle · ${report.database.pool.waiting} waiting`
                      : 'Pool telemetry unavailable'}
                  </dd>
                </div>
                <div>
                  <dt>Tenant isolation</dt>
                  <dd>Application-enforced (<code>TenantDb</code>) · {report.database.rlsPoliciesCount} PostgreSQL RLS policies</dd>
                </div>
                <div>
                  <dt>Encryption key</dt>
                  <dd>
                    <Badge tone={report.security.encryptionConfigured ? 'success' : 'warning'}>
                      {report.security.encryptionConfigured ? 'Configured' : 'Not configured'}
                    </Badge>
                  </dd>
                </div>
                <div>
                  <dt>Active record counts</dt>
                  <dd className="small muted">
                    {report.counts.contacts.toLocaleString()} contacts · {report.counts.leads.toLocaleString()} leads · {report.counts.deals.toLocaleString()} deals ({report.counts.dealLineItems.toLocaleString()} line items) · {report.counts.schoolBranches.toLocaleString()} branches · {report.counts.schoolGroups.toLocaleString()} groups · {report.counts.activities.toLocaleString()} activities
                  </dd>
                </div>
              </dl>
            </Card>

            <Card title="Backup & disaster recovery">
              <dl className="props">
                <div>
                  <dt>Backup export API</dt>
                  <dd>
                    <Badge tone={report.backup.endpointConfigured ? 'info' : 'danger'}>
                      {report.backup.endpointConfigured ? 'Key configured' : 'Not configured (503)'}
                    </Badge>
                  </dd>
                </div>
                <div>
                  <dt>Last verified backup</dt>
                  <dd>
                    {report.backup.lastVerifiedBackupAt
                      ? when(report.backup.lastVerifiedBackupAt, true)
                      : <Badge tone="warning">Not verified</Badge>}
                  </dd>
                </div>
                <div><dt>Point-in-time recovery</dt><dd>{report.backup.pitrStatus}</dd></div>
                <div><dt>Restore drill</dt><dd>{report.backup.lastRestoreTestStatus}</dd></div>
                <div>
                  <dt>Cron secret</dt>
                  <dd>
                    <Badge tone={report.security.cronConfigured ? 'info' : 'neutral'}>
                      {report.security.cronConfigured ? 'Configured' : 'Not set'}
                    </Badge>
                  </dd>
                </div>
              </dl>
              <div className="section-title"><h3>Recovery notes</h3></div>
              <ul className="links">
                {report.backup.caveats.map((c, idx) => (
                  <li key={idx}><span className="small muted">{c}</span></li>
                ))}
              </ul>
            </Card>
          </div>

          <Card
            title="Data integrity, sync & schema checks"
            flush
            actions={
              <div className="tabs" role="tablist" aria-label="Filter checks by category">
                {([
                  ['all', 'All'],
                  ['integrity', 'Integrity'],
                  ['sync', 'Sync & Queues'],
                  ['schema', 'Schema'],
                  ['security', 'Security'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    className="tab"
                    aria-selected={category === key}
                    onClick={() => setCategory(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          >
            <div className="filter-bar">
              <input
                className="input input-search"
                type="search"
                value={checkQuery}
                onChange={(e) => setCheckQuery(e.target.value)}
                placeholder="Search health checks…"
                aria-label="Search health checks"
              />
              <ColoredSelect className="input" aria-label="Filter by severity" value={checkSeverity} onChange={(e) => setCheckSeverity(e.target.value as 'all' | HygieneCheck['severity'])}>
                <option value="all">All severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="warning">Warning</option>
                <option value="ok">Passing</option>
              </ColoredSelect>
              <ColoredSelect className="input" aria-label="Filter by resolution status" value={checkResolution} onChange={(e) => setCheckResolution(e.target.value as 'all' | 'unresolved' | 'passing')}>
                <option value="all">All statuses</option>
                <option value="unresolved">Unresolved / Flagged</option>
                <option value="passing">Passing</option>
              </ColoredSelect>
              <button
                type="button"
                className="af-quick-pill"
                aria-pressed={checkResolution === 'unresolved'}
                onClick={() => setCheckResolution((r) => (r === 'unresolved' ? 'all' : 'unresolved'))}
              >
                Unresolved Hygiene Issues ({issueChecks})
              </button>
              {(category !== 'all' || checkSeverity !== 'all' || checkResolution !== 'all' || checkQuery) && (
                <button type="button" className="link-btn small" onClick={() => { setCategory('all'); setCheckSeverity('all'); setCheckResolution('all'); setCheckQuery(''); }}>
                  Reset
                </button>
              )}
            </div>
            {filteredChecks.length === 0 ? (
              <EmptyState
                icon="check"
                title="No checks match your filters"
                action={<Button size="sm" onClick={() => { setCategory('all'); setCheckSeverity('all'); setCheckResolution('all'); setCheckQuery(''); }}>Reset filters</Button>}
              />
            ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Check</th>
                    <th>Status</th>
                    <th>Findings</th>
                    <th>Summary &amp; next step</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {filteredChecks.map((c) => (
                    <tr key={c.key}>
                      <td><strong>{c.label}</strong><div className="small muted">{c.category} · Checked {when(report.checkedAt, true)}</div></td>
                      <td><Badge tone={severityTone(c.severity)}>{severityLabel(c.severity)}</Badge></td>
                      <td className="num">{c.count.toLocaleString()}</td>
                      <td>
                        <div>{c.summary}</div>
                        <div className="small muted">{c.actionHint}</div>
                      </td>
                      <td>
                        <button type="button" className="link-btn" onClick={() => setSelectedCheck(c)}>Details</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
          </Card>

          <Card
            title={report.database.migrations.totalFiles ? 'Applied schema migrations (' + report.database.migrations.appliedCount + '/' + report.database.migrations.totalFiles + ')' : 'Migration files unavailable'}
            actions={
              <Button size="sm" onClick={() => setShowMigrations((s) => !s)}>
                {showMigrations ? 'Hide list' : 'Show migrations'}
              </Button>
            }
          >
            {!showMigrations ? (
              <p className="small muted">
                Latest migration applied: {report.database.migrations.latestAppliedAt ? when(report.database.migrations.latestAppliedAt, true) : 'Unknown'}.{' '}
                {report.database.migrations.items.length > 0 && report.database.migrations.items.every(m => m.checksumMatch === true)
                  ? 'All repository SQL files match recorded SHA-256 checksums.'
                  : 'Expand the migration list to review earlier versions, pending files or unavailable checksums.'}
              </p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>File</th><th>State</th><th>Checksum parity</th><th>Applied at</th></tr>
                  </thead>
                  <tbody>
                    {report.database.migrations.items.map((m) => (
                      <tr key={m.name}>
                        <td><code>{m.name}</code></td>
                        <td><Badge tone={m.applied ? 'success' : 'warning'}>{m.applied ? 'Applied' : 'Pending'}</Badge></td>
                        <td>
                          {m.compatible ? <Badge tone="info">Earlier SQL · schema verified</Badge> : m.checksumMatch === true
                            ? <Badge tone="success">Verified</Badge>
                            : m.checksumMatch === false
                              ? <Badge tone="danger">Mismatch</Badge>
                              : <Badge tone="neutral">Not checked</Badge>}
                        </td>
                        <td className="muted">{m.appliedAt ? when(m.appliedAt, true) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Operational error log (masked)" flush>
            <div className="filter-bar">
              <input
                className="input input-search"
                type="search"
                value={logQuery}
                onChange={(e) => setLogQuery(e.target.value)}
                placeholder="Search operational failures…"
                aria-label="Search operational failures"
              />
              <ColoredSelect className="input" aria-label="Filter log source" value={logSource} onChange={(e) => setLogSource(e.target.value as 'all' | HygieneLogEntry['source'])}>
                <option value="all">All sources</option>
                <option value="integration">Integrations</option>
                <option value="automation">Automation</option>
                <option value="email">Email sending</option>
                <option value="import">Imports</option>
                <option value="auth">Sign-in failures</option>
              </ColoredSelect>
              <ColoredSelect className="input" aria-label="Filter log severity" value={logSeverity} onChange={(e) => setLogSeverity(e.target.value as 'all' | HygieneLogEntry['severity'])}>
                <option value="all">All severities</option>
                <option value="danger">Error</option>
                <option value="warning">Warning</option>
              </ColoredSelect>
              <ColoredSelect className="input" aria-label="Filter detection date" value={logWindowDays} onChange={(e) => setLogWindowDays(e.target.value)}>
                <option value="all">Any detection time</option>
                <option value="1">Last 24 hours</option>
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
              </ColoredSelect>
              {(logQuery || logSource !== 'all' || logSeverity !== 'all' || logWindowDays !== 'all') && (
                <button type="button" className="link-btn small" onClick={() => { setLogQuery(''); setLogSource('all'); setLogSeverity('all'); setLogWindowDays('all'); }}>
                  Reset
                </button>
              )}
            </div>
            {filteredLogs.length === 0 ? (
              <EmptyState icon="check" title={report.logs.length === 0 ? 'No operational errors recorded' : 'No matching log entries'}>
                {report.logs.length === 0
                  ? 'No failed webhook executions, failed emails, stalled imports, or automation errors were found for your organization.'
                  : 'Try clearing the search box or choosing another source.'}
              </EmptyState>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>Source</th><th>Severity</th><th>Event</th><th>Masked detail</th><th>When</th><th /></tr>
                  </thead>
                  <tbody>
                    {!report && <SkeletonRows cols={6} rows={3} />}
                    {filteredLogs.map((l) => (
                      <tr key={`${l.source}-${l.id}`}>
                        <td><Badge tone="neutral">{l.source}</Badge></td>
                        <td><Badge tone={l.severity}>{l.severity === 'danger' ? 'Error' : 'Warning'}</Badge></td>
                        <td><strong>{l.title}</strong></td>
                        <td className="small muted">{l.detail}</td>
                        <td className="muted">{when(l.at, true)}</td>
                        <td>{l.href ? <Link href={l.href} className="link-btn">Inspect</Link> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {selectedCheck && (
            <Dialog title={selectedCheck.label} description={selectedCheck.summary} onClose={() => setSelectedCheck(null)}>
              <div className="stack">
                <div>
                  <Badge tone={severityTone(selectedCheck.severity)}>{severityLabel(selectedCheck.severity)}</Badge>{' '}
                  <span className="small muted">Category: {selectedCheck.category} · Count: {selectedCheck.count}</span>
                </div>
                <p>Checked {new Date(report.checkedAt).toLocaleString()} · Read only</p>
                <p>{selectedCheck.actionHint}</p>
                {selectedCheck.items && selectedCheck.items.length > 0 ? (
                  <div>
                    <div className="section-title"><h3>Affected records (sample)</h3></div>
                    <ul className="links">
                      {selectedCheck.items.map((item) => (
                        <li key={item.id}>
                          {item.href ? <Link href={item.href}>{item.label}</Link> : <span>{item.label}</span>}
                          {item.detail && <span className="sub">{item.detail}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="small muted">
                    {selectedCheck.count === 0
                      ? 'No affected records were detected in this read-only check.'
                      : 'Review the operational metrics and settings pages noted above.'}
                  </p>
                )}
                <div className="form-actions">
                  <Button variant="primary" onClick={() => setSelectedCheck(null)}>Close</Button>
                </div>
              </div>
            </Dialog>
          )}
        </>
      )}
    </div>
  );
}
