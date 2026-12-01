// Shared helpers for the local (single computer) setup: the .env file, plain-English failures, running commands.
// Used by setup.mjs and start.mjs, which the Windows script "Start CRM.bat" runs. They also work on Mac and Linux.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const LOCAL = join(ROOT, '.local');
export const ENV_FILE = join(ROOT, '.env');
export const IS_WINDOWS = process.platform === 'win32';
mkdirSync(LOCAL, { recursive: true });

/** A problem the person can act on. `fix` says what to do, in plain words. */
export class Problem extends Error {
  constructor(message, fix, exitCode = 1) { super(message); this.fix = fix; this.exitCode = exitCode; }
}

/** Everything the setup prints also goes to .local/setup.log, so a failed run can be sent to the CRM team. */
export const LOG = join(LOCAL, 'setup.log');
export function log(text) {
  process.stdout.write(text);
  try { appendFileSync(LOG, text); } catch { /* logging must never stop the setup */ }
}

/** Prints a clear stop message (no stack traces) and exits with an error code the Windows script notices. */
export function fail(e) {
  const line = '-'.repeat(70);
  console.error(`\n${line}\nSTOPPED: ${e.message}`);
  if (e.fix) console.error(`\nWhat to do: ${e.fix}`);
  if (!(e instanceof Problem)) console.error(`\n(Technical detail: ${e.stack ?? e})`);
  console.error(line);
  try { appendFileSync(LOG, `STOPPED: ${e.message}\nWhat to do: ${e.fix ?? ''}\n${e instanceof Problem ? '' : e.stack}\n`); } catch { /* ignore */ }
  process.exit(e.exitCode ?? 1);
}

export const step = (n, total, text) => log(`\n[${n}/${total}] ${text}\n`);
export const ok = (text) => log(`      OK: ${text}\n`);

// ---------------------------------------------------------------- .env

/** Reads KEY=value lines (no quotes, no expansion), keeping their order. */
export function readEnv(file = ENV_FILE) {
  const out = new Map();
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = raw.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out.set(m[1], m[2]);
  }
  return out;
}

export function writeEnv(values, file = ENV_FILE) {
  const lines = [
    '# Settings for this computer, written by the CRM setup. Keep this file private: it holds passwords.',
    '# Safe to edit by hand (for example to paste the Google sign-in values), then run the setup again.',
    ...[...values].map(([k, v]) => `${k}=${v}`),
  ];
  writeFileSync(file, lines.join('\n') + '\n');
}

export const secret = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** process.env plus the .env values (process.env wins, so the Windows script can pass one-off values). */
export function envWithFile() {
  return { ...Object.fromEntries(readEnv()), ...process.env };
}

// ---------------------------------------------------------------- commands

/** Runs a command in the repo, showing its output and logging it. Rejects with a Problem (and `fix`) if it fails. */
export function run(cmd, args, { cwd = ROOT, env = process.env, what, fix, quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const shell = IS_WINDOWS && /\.(cmd|bat)$/i.test(cmd);
    const c = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell });
    let buffered = '';
    const out = (d) => { const t = String(d); try { appendFileSync(LOG, t); } catch { /* ignore */ } if (quiet) buffered += t; else process.stdout.write(t); };
    c.stdout.on('data', out); c.stderr.on('data', out);
    c.on('error', (e) => reject(new Problem(`${what ?? cmd} could not start (${e.message})`, fix)));
    c.on('close', (code) => {
      if (code === 0) return resolve();
      if (quiet) process.stdout.write(buffered.slice(-4000));
      reject(new Problem(`${what ?? cmd} failed`, fix));
    });
  });
}

/** pnpm, as installed by the Windows script (npm i -g pnpm) or already on the computer. */
export const PNPM = IS_WINDOWS ? 'pnpm.cmd' : 'pnpm';
export const NODE = process.execPath;

export function stamp(name) {
  const f = join(LOCAL, name);
  return { get: () => (existsSync(f) ? readFileSync(f, 'utf8').trim() : ''), set: (v) => writeFileSync(f, v + '\n') };
}

/** Identifies the code and dependencies in this folder, so builds and tests rerun only after an update. */
export function codeVersion() {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const lock = existsSync(join(ROOT, 'pnpm-lock.yaml')) ? readFileSync(join(ROOT, 'pnpm-lock.yaml')).length : 0;
  const dirty = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, encoding: 'utf8' });
  return `${(head.stdout || 'no-git').trim()}:${lock}:${(dirty.stdout || '').trim() ? 'changed' : 'clean'}`;
}
