// Sets up (or updates) the CRM on this computer. Safe to run any number of times: each step checks
// what is already done and only does what is missing.
//
//   node scripts/local/setup.mjs [--force]
//
// Expects the dependencies to be installed (pnpm install) and PostgreSQL running on this computer.
// Optional inputs, passed by the Windows script:
//   CRM_PG_ADMIN_URL          postgres://postgres:<password>@127.0.0.1:5432/postgres  (only needed the first time,
//                             to create the CRM's own database user and database)
//   CRM_GOOGLE_CLIENT_ID      the two values from the Google sign-in app (docs/google-sign-in.md)
//   CRM_GOOGLE_CLIENT_SECRET
import pg from 'pg';
import { LOG, NODE, PNPM, Problem, codeVersion, envWithFile, fail, log, ok, readEnv, run, secret, stamp, step, writeEnv } from './lib.mjs';

const FORCE = process.argv.includes('--force');
const TOTAL = 6;
const PG_HOST = process.env.CRM_PG_HOST ?? '127.0.0.1';
const PG_PORT = process.env.CRM_PG_PORT ?? '5432';

async function main() {
  log(`\n===== Setup ${new Date().toISOString()} (log: ${LOG}) =====\n`);
  // 1. Settings ----------------------------------------------------------------------------------------
  step(1, TOTAL, 'Settings for this computer (.env)');
  const env = readEnv();
  const had = env.size > 0;
  const keep = (k, v) => { if (!env.get(k)) env.set(k, v); };
  const dbPassword = secret(18);
  keep('DATABASE_URL', `postgres://crm:${dbPassword}@${PG_HOST}:${PG_PORT}/crm`);
  keep('MIGRATOR_DATABASE_URL', env.get('DATABASE_URL'));
  keep('APP_URL', 'http://localhost:3000');
  keep('BETTER_AUTH_SECRET', secret(36));
  keep('GOOGLE_CLIENT_ID', 'NOT_SET_YET');
  keep('GOOGLE_CLIENT_SECRET', 'NOT_SET_YET');
  keep('GOOGLE_HOSTED_DOMAIN', 'suraasa.com');
  keep('PORT', '4000');
  keep('HOST', '127.0.0.1');
  keep('API_INTERNAL_URL', 'http://127.0.0.1:4000');
  const gid = process.env.CRM_GOOGLE_CLIENT_ID?.trim();
  const gsecret = process.env.CRM_GOOGLE_CLIENT_SECRET?.trim();
  if (gid || gsecret) {
    if (!gid || !gsecret) throw new Problem('Only one of the two Google sign-in values was given', 'Run the setup again and paste both: the Client ID and the Client secret.');
    if (!/\.apps\.googleusercontent\.com$/.test(gid)) throw new Problem('That Google Client ID does not look right', 'It ends in .apps.googleusercontent.com. Copy it again from the Google Cloud Console and run the setup again.');
    env.set('GOOGLE_CLIENT_ID', gid);
    env.set('GOOGLE_CLIENT_SECRET', gsecret);
  }
  writeEnv(env);
  ok(had ? 'kept your existing settings' : 'created new settings with fresh random passwords');
  const googleReady = !/NOT_SET_YET|CHANGE_ME/.test(env.get('GOOGLE_CLIENT_ID'));
  ok(googleReady ? 'Google sign-in values are present' : 'Google sign-in is not set up yet (the CRM will start, but nobody can sign in)');

  // 2. Database ----------------------------------------------------------------------------------------
  step(2, TOTAL, 'CRM database in PostgreSQL');
  await ensureDatabase(env.get('DATABASE_URL'));

  const all = envWithFile();
  const version = codeVersion();

  // 3. Tables (migrations) -----------------------------------------------------------------------------
  step(3, TOTAL, 'Database tables');
  await run(PNPM, ['--filter', '@crm/db', 'build'], { env: all, what: 'Preparing the database code', quiet: true, fix: 'Run the setup again. If it stops here twice, send the setup log to the CRM team.' });
  await run(NODE, ['packages/db/dist/migrate-cli.js'], { env: all, what: 'Creating or updating the tables', fix: 'Send the setup log to the CRM team. Your data is safe: a failed update is rolled back.' });

  // 4. Sample data, once, only into an empty CRM ----------------------------------------------------------
  step(4, TOTAL, 'Sample data (made-up schools and contacts to try things out)');
  const sample = stamp('sample-data-loaded');
  if (sample.get()) ok('already loaded earlier (or skipped), not adding again');
  else if (await countContacts(all.DATABASE_URL) > 0) { ok('your CRM already has contacts, so no sample data is added'); sample.set('skipped: CRM had data'); }
  else {
    await run(NODE, ['packages/db/dist/sample-data.js', '--contacts=2000'], { env: all, what: 'Loading sample data', fix: 'Run the setup again.' });
    sample.set(new Date().toISOString());
  }

  // 5. Tests, after every code update -------------------------------------------------------------------
  step(5, TOTAL, 'Checking the CRM works on this computer (automatic tests, about a minute)');
  const tested = stamp('tests-passed');
  if (!FORCE && tested.get() === version) ok('already checked for this version');
  else {
    const server = new URL(all.DATABASE_URL); server.pathname = '/postgres';
    await run(PNPM, ['-r', 'test'], {
      env: { ...all, TEST_DATABASE_URL: server.toString() }, what: 'The automatic tests',
      fix: 'Do not use this version yet. Send the setup log to the CRM team; the last version that passed still works if you go back to it.',
    });
    tested.set(version);
  }

  // 6. Build the website and API, after every code update ---------------------------------------------------
  step(6, TOTAL, 'Building the CRM (a few minutes the first time)');
  const built = stamp('built');
  if (!FORCE && built.get() === version) ok('already built for this version');
  else {
    await run(PNPM, ['build'], {
      env: { ...all, PROXY_API: '1', NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production' }, what: 'Building the CRM',
      fix: 'Close other programs to free memory and run the setup again. If it stops here twice, send the setup log to the CRM team.',
    });
    built.set(version);
  }
  log('\nSetup finished.\n');
}

/** Makes sure the CRM's own database user and database exist, using the PostgreSQL admin login only if needed. */
async function ensureDatabase(url) {
  const target = new URL(url);
  const user = decodeURIComponent(target.username);
  const password = decodeURIComponent(target.password);
  const dbName = target.pathname.slice(1);
  const first = await tryConnect(url);
  if (first.ok) { ok(`connected to database "${dbName}"`); return; }
  if (first.code === 'ECONNREFUSED' || first.code === 'ETIMEDOUT') {
    throw new Problem(`PostgreSQL is not answering on ${target.host}`, 'Start the "postgresql" service: press the Windows key, type Services, find the one whose name starts with postgresql, right-click it and choose Start. Then run the setup again.');
  }
  const adminUrl = process.env.CRM_PG_ADMIN_URL;
  // Exit code 3 tells the Windows script to ask for the PostgreSQL admin password and run this again.
  if (!adminUrl) throw new Problem(`The CRM database is not ready yet (${first.message})`, 'Run "Start CRM" again; it asks for the PostgreSQL admin password when it needs it.', 3);
  const admin = new pg.Client({ connectionString: adminUrl });
  try { await admin.connect(); } catch (e) {
    if (e.code === '28P01') throw new Problem('The PostgreSQL admin password was not accepted', 'Run the setup again and type the password you chose when PostgreSQL was installed.');
    throw new Problem(`Could not sign in to PostgreSQL as admin (${e.message})`, 'Check that PostgreSQL is running, then run the setup again.');
  }
  try {
    const role = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [user]);
    const pw = admin.escapeLiteral(password);
    if (role.rowCount) await admin.query(`ALTER ROLE ${admin.escapeIdentifier(user)} WITH LOGIN CREATEDB PASSWORD ${pw}`);
    else await admin.query(`CREATE ROLE ${admin.escapeIdentifier(user)} WITH LOGIN CREATEDB PASSWORD ${pw}`);
    ok(role.rowCount ? `database user "${user}" already existed; password set to the one in .env` : `created database user "${user}"`);
    const db = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (db.rowCount) ok(`database "${dbName}" already existed`);
    else {
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(dbName)} OWNER ${admin.escapeIdentifier(user)} ENCODING 'UTF8' TEMPLATE template0`);
      ok(`created database "${dbName}"`);
    }
  } finally { await admin.end(); }
  const again = await tryConnect(url);
  if (!again.ok) throw new Problem(`Still cannot open the CRM database (${again.message})`, 'Send the setup log to the CRM team.');
}

async function tryConnect(url) {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 8000 });
  try { await c.connect(); await c.query('SELECT 1'); return { ok: true }; } catch (e) { return { ok: false, code: e.code, message: e.message }; } finally { await c.end().catch(() => {}); }
}

async function countContacts(url) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return Number((await c.query('SELECT count(*) AS n FROM contacts')).rows[0].n); } finally { await c.end(); }
}

main().catch(fail);
