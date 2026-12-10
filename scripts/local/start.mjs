// Starts the CRM on this computer (API and website), waits until it answers, and opens it in the browser.
// Keep the window open while you use the CRM; close it (or press Ctrl+C) to stop the CRM.
//
//   node scripts/local/start.mjs [--no-browser]
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { IS_WINDOWS, LOCAL, NODE, Problem, ROOT, envWithFile, fail } from './lib.mjs';

const env = envWithFile();
const APP_URL = env.APP_URL ?? 'http://localhost:3000';
const webPort = new URL(APP_URL).port || '3000';
const apiPort = env.PORT ?? '4000';
const host = env.HOST ?? '127.0.0.1';
const health = `http://127.0.0.1:${webPort}/api/health`;
const children = [];

async function answers(url) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); return r.ok ? await r.json().catch(() => ({})) : null; } catch { return null; }
}

function openBrowser(url) {
  if (process.argv.includes('--no-browser')) return;
  const [cmd, args] = IS_WINDOWS ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

async function portFree(port) {
  const net = await import('node:net');
  return new Promise((resolve) => {
    const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
    s.listen(Number(port), host);
  });
}

async function main() {
  const already = await answers(health);
  if (already?.ok) {
    console.log(`\nThe CRM is already running. Opening ${APP_URL}`);
    openBrowser(APP_URL);
    return;
  }
  const api = join(ROOT, 'apps', 'api', 'dist', 'main.js');
  const next = join(ROOT, 'apps', 'web', 'node_modules', 'next', 'dist', 'bin', 'next');
  if (!existsSync(api) || !existsSync(join(ROOT, 'apps', 'web', '.next', 'BUILD_ID'))) throw new Problem('The CRM has not been built yet', 'Run the setup ("Start CRM") again; it builds the CRM before starting it.');
  for (const [name, port] of [['website', webPort], ['API', apiPort]]) {
    if (!(await portFree(port))) throw new Problem(`Port ${port}, which the CRM ${name} uses, is taken by another program`, `Restart the computer and try again. If that does not help, another program is using port ${port}; close it first.`);
  }

  const logFile = (n) => createWriteStream(join(LOCAL, `${n}.log`), { flags: 'a' });
  const startChild = (name, args, cwd, extra = {}) => {
    const log = logFile(name);
    log.write(`\n--- started ${new Date().toISOString()} ---\n`);
    const c = spawn(NODE, args, { cwd, env: { ...env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    c.stdout.pipe(log); c.stderr.pipe(log);
    c.stderr.on('data', (d) => { if (/error/i.test(String(d))) process.stderr.write(`[${name}] ${d}`); });
    c.on('exit', (code) => { if (!stopping) { console.error(`\nThe CRM ${name} stopped unexpectedly (code ${code}). Details are in .local\\${name}.log. Run "Start CRM" again.`); stop(1); } });
    children.push(c);
  };
  let stopping = false;
  const stop = (code = 0) => { stopping = true; for (const c of children) c.kill(); setTimeout(() => process.exit(code), 500); };
  process.on('SIGINT', () => { console.log('\nStopping the CRM...'); stop(0); });
  process.on('SIGTERM', () => stop(0));

  console.log('\nStarting the CRM...');
  startChild('api', [api], join(ROOT, 'apps', 'api'));
  startChild('web', [next, 'start', '-p', webPort, '-H', host], join(ROOT, 'apps', 'web'));

  for (let i = 0; i < 90; i++) {
    const h = await answers(health);
    if (h?.ok) {
      const google = !/NOT_SET_YET|CHANGE_ME/.test(env.GOOGLE_CLIENT_ID ?? 'NOT_SET_YET');
      console.log('\n======================================================================');
      console.log(`  The CRM is running:  ${APP_URL}`);
      console.log('  Keep this window open while you use it. Close it to stop the CRM.');
      if (!google) console.log('  Google sign-in is not set up yet, so the sign-in page will say so.');
      console.log('======================================================================\n');
      openBrowser(APP_URL);
      return;
    }
    if (h && h.db === false && i > 5) throw new Problem('The CRM started but cannot reach its database', 'Check that the PostgreSQL service is running (Windows key, type Services), then run "Start CRM" again.');
    await new Promise((r) => setTimeout(r, 2000));
  }
  stop(1);
  throw new Problem('The CRM did not start within 3 minutes', 'Run "Start CRM" again. If it happens twice, send the files in the .local folder to the CRM team.');
}

main().catch((e) => { for (const c of children) c.kill(); fail(e); });
