// Read-only dry run for an authorized operator. No customer names, raw logs or configuration values.
import { createDb } from './client';
import { TenantDb } from './tenant';
import { getDatabaseHygieneReport } from './hygiene';

async function preview() {
  const url = process.env.HYGIENE_DATABASE_URL;
  const orgId = process.env.HYGIENE_ORG_ID;
  if (!url || !orgId || !process.argv.includes('--dry-run')) throw new Error('Missing dry-run inputs');
  const { db, pool } = createDb(url, 1);
  try {
    const org = await pool.query('SELECT 1 FROM organizations WHERE id=$1', [orgId]);
    if (org.rowCount !== 1) throw new Error('Unknown organization');
    const report = await getDatabaseHygieneReport(new TenantDb(db, orgId), db, {
      deploymentTarget: 'server', backupConfigured: false, encryptionConfigured: false, cronConfigured: false,
    });
    const { checkedAt, counts, database, checks } = report;
    console.log(JSON.stringify({
      checkedAt, counts, migrations: database.migrations, diagnosticClientTls: database.sslActive,
      serverTls: database.backendSsl, policies: database.rlsPoliciesCount,
      checks: checks.filter(c => c.category !== 'security' && c.key !== 'scheduler').map(c => ({
        key: c.key, severity: c.severity, findings: c.count, summary: c.summary, action: c.actionHint,
        review: c.items?.map(item => ({ id: item.id, reason: item.detail })),
      })),
    }, null, 2));
  } finally { await pool.end(); }
}
preview().catch(() => {
  console.error('Read-only preview failed. Check --dry-run, HYGIENE_DATABASE_URL, HYGIENE_ORG_ID and read access.');
  process.exitCode = 1;
});
