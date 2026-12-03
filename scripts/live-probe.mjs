// Read-only checks of the live CRM that need no account. Run by .github/workflows/live-probe.yml.
// Nothing here creates, changes or deletes data. Sign-in attempts use made-up addresses only.
const BASE = process.env.LIVE_URL || 'https://web-rho-one-73.vercel.app';
const results = [];
const rec = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${name} | ${detail}`); };
const get = (p, init = {}) => fetch(BASE + p, { redirect: 'manual', ...init });

async function headers(path, want) {
  const r = await get(path);
  for (const [h, test] of Object.entries(want)) {
    const v = r.headers.get(h);
    rec(`${path} header ${h}`, v != null && test(v), v ?? '(missing)');
  }
  return r;
}

const has = (s) => (v) => v.toLowerCase().includes(s);
await headers('/sign-in', {
  'content-security-policy': has("frame-ancestors 'none'"),
  'x-frame-options': (v) => v.toUpperCase() === 'DENY',
  'x-content-type-options': has('nosniff'),
  'referrer-policy': () => true,
  'strict-transport-security': has('max-age='),
  'permissions-policy': () => true,
});
const h = await headers('/api/health', {
  'x-content-type-options': has('nosniff'),
  'x-frame-options': (v) => v.toUpperCase() === 'DENY',
  'content-security-policy': has("default-src 'none'"),
  'cache-control': has('no-store'),
});
rec('/api/health body', h.status === 200, `${h.status} ${await h.text()}`);
rec('/api/health hides x-powered-by', !h.headers.get('x-powered-by'), h.headers.get('x-powered-by') ?? '(absent)');

for (const [m, p] of [['GET', '/api/me'], ['GET', '/api/records/contacts'], ['GET', '/api/records/deals'], ['GET', '/api/tasks'],
  ['GET', '/api/reports'], ['GET', '/api/integrations'], ['GET', '/api/imports'], ['GET', '/api/users'], ['GET', '/api/activities'],
  ['POST', '/api/records/contacts'], ['GET', '/api/records/contacts/export']]) {
  const r = await get(p, { method: m, headers: { 'content-type': 'application/json' }, body: m === 'POST' ? '{"firstName":"ZZ Probe"}' : undefined });
  const body = (await r.text()).slice(0, 120).replace(/\s+/g, ' ');
  rec(`${m} ${p} without sign-in is refused`, r.status === 401 || r.status === 403, `${r.status} ${body}`);
}

for (const [label, auth] of [['no key', undefined], ['wrong key', 'Bearer ' + 'x'.repeat(48)], ['empty bearer', 'Bearer ']]) {
  for (const p of ['/api/backup/manifest', '/api/backup/rows?table=auth_accounts', '/api/backup/rows?table=contacts']) {
    const r = await get(p, { headers: auth ? { authorization: auth } : {} });
    const body = (await r.text()).slice(0, 160).replace(/\s+/g, ' ');
    const leaked = /password|scrypt|access_token|"rows"/i.test(body);
    rec(`backup ${p} with ${label} is refused`, (r.status === 401 || r.status === 503) && !leaked, `${r.status} ${body}`);
  }
}

const signIn = async (email) => {
  const r = await get('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ email, password: 'Not-a-real-password-123!' }) });
  return [r.status, (await r.text()).slice(0, 160).replace(/\s+/g, ' ')];
};
for (const e of ['zz.probe.nobody@suraasa.com', 'zz.probe@gmail.com']) {
  const [s, b] = await signIn(e);
  rec(`sign-in refused for ${e}`, s >= 400 && s < 500 && !/token|session/i.test(b), `${s} ${b}`);
}
{
  const r = await get('/api/auth/sign-up/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ email: 'zz.probe.signup@gmail.com', password: 'Not-a-real-password-123!', name: 'ZZ Probe' }) });
  const b = (await r.text()).slice(0, 160).replace(/\s+/g, ' ');
  rec('self sign-up is refused', r.status >= 400, `${r.status} ${b}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
