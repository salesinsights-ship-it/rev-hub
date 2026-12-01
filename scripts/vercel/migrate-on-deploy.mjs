// Runs during the API's build on Vercel (apps/api/vercel.json): brings the database tables up to date before the
// new version goes live. Each environment has its own database, so a Preview build updates the Preview database
// and a Production build updates the Production one. Migrations only ever add; each file runs in a transaction,
// so a failed one changes nothing and stops the deploy.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) {
  if (process.env.VERCEL) {
    console.error(`MIGRATOR_DATABASE_URL is not set for the ${process.env.VERCEL_ENV ?? ''} environment of this Vercel project. See docs/vercel.md.`);
    process.exit(1);
  }
  console.log('MIGRATOR_DATABASE_URL is not set, so the database is not updated (fine for a local test build).');
  process.exit(0);
}
if (/-pooler\./.test(new URL(url).hostname)) {
  console.error('MIGRATOR_DATABASE_URL must be the direct address (without "-pooler"), because migrations hold a lock for their whole run. See docs/vercel.md.');
  process.exit(1);
}
console.log(`Updating the ${process.env.VERCEL_ENV ?? 'local'} database tables...`);
const cli = fileURLToPath(new URL('../../packages/db/dist/migrate-cli.js', import.meta.url));
const r = spawnSync(process.execPath, [cli], { stdio: 'inherit', env: process.env });
process.exit(r.status ?? 1);
