// Every page at desktop, tablet and phone sizes: console errors, failed requests, sideways scrolling, broken images,
// small tap targets and load time. Local databases only. Screenshots go to E2E_SHOTS (default e2e-shots/crawl).
//   E2E_DATABASE_URL=postgres://... BETTER_AUTH_SECRET=... node e2e/page-crawl.mjs
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import pg from 'pg';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const SECRET = process.env.BETTER_AUTH_SECRET;
const ORG = '00000000-0000-7000-8000-000000000001';
if (!process.env.E2E_DATABASE_URL || !SECRET) { console.error('Set E2E_DATABASE_URL and BETTER_AUTH_SECRET.'); process.exit(2); }
const host = new URL(process.env.E2E_DATABASE_URL).hostname;
if (!['127.0.0.1', 'localhost', '[::1]', 'postgres'].includes(host)) { console.error(`Refusing to run against ${host}: local databases only.`); process.exit(2); }
const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
await db.connect();
const OUT = process.env.E2E_SHOTS ?? 'e2e-shots/crawl';
mkdirSync(OUT, { recursive: true });

async function cookieFor(email) {
  const u = (await db.query('SELECT id FROM users WHERE email = $1', [email])).rows[0];
  await db.query("UPDATE users SET status = 'active' WHERE id = $1", [u.id]);
  const token = randomBytes(24).toString('hex');
  await db.query("INSERT INTO auth_sessions (id, org_id, user_id, token, expires_at) VALUES ($1,$2,$3,$4, NOW() + INTERVAL '2 hours')", [randomUUID(), ORG, u.id, token]);
  const sig = createHmac('sha256', SECRET).update(token).digest('base64');
  return { name: 'better-auth.session_token', value: encodeURIComponent(`${token}.${sig}`), url: BASE };
}
const one = async (q) => (await db.query(q)).rows[0]?.id;
const ids = {
  contact: await one('SELECT id FROM contacts WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1'),
  school: await one('SELECT id FROM school_branches WHERE deleted_at IS NULL LIMIT 1'),
  group: await one('SELECT id FROM school_groups WHERE deleted_at IS NULL LIMIT 1'),
  deal: await one('SELECT id FROM deals WHERE deleted_at IS NULL LIMIT 1'),
  lead: await one('SELECT id FROM leads WHERE deleted_at IS NULL LIMIT 1'),
};
const pages = [
  '/', '/records/contacts', `/records/contacts/${ids.contact}`, '/records/school-branches', `/records/school-branches/${ids.school}`,
  '/records/school-groups', `/records/school-groups/${ids.group}`, '/records/leads', ids.lead ? `/records/leads/${ids.lead}` : null,
  '/records/deals', `/records/deals/${ids.deal}`, '/deals/board', '/deals/forecast', '/tasks', '/reports', '/data-quality', '/import',
  '/email/templates', '/email/sent', '/settings/users', '/settings/fields', '/settings/pipelines', '/settings/email', '/settings/hygiene',
  '/settings/integrations', '/settings/integrations/new', '/settings/integrations/new/api', '/settings/integrations/new/receive',
  '/records/nonsense', '/this-page-does-not-exist',
].filter(Boolean);
const sizes = { desktop: { width: 1440, height: 900 }, tablet: { width: 820, height: 1180 }, phone: { width: 390, height: 844 } };

const browser = await chromium.launch();
const results = [];
for (const [sizeName, viewport] of Object.entries(sizes)) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await ctx.addCookies([await cookieFor('anisha.behera@suraasa.com')]);
  const page = await ctx.newPage();
  let consoleErrors = [];
  let failed = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/_next/static')) failed.push(`${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`); });
  for (const path of pages) {
    consoleErrors = []; failed = [];
    const t = Date.now();
    let status = 0;
    try {
      const resp = await page.goto(BASE + path, { waitUntil: 'networkidle', timeout: 30000 });
      status = resp?.status() ?? 0;
    } catch (e) { consoleErrors.push('GOTO ' + String(e).slice(0, 150)); }
    const ms = Date.now() - t;
    const info = await page.evaluate(() => {
      const overflowX = document.documentElement.scrollWidth - window.innerWidth;
      const brokenImgs = [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src);
      // Elements sticking out past the right edge (the usual cause of sideways scrolling on phones).
      const wide = [];
      if (overflowX > 1) for (const el of document.querySelectorAll('body *')) {
        const r = el.getBoundingClientRect();
        if (r.right > window.innerWidth + 1 && r.width > 0 && getComputedStyle(el).position !== 'fixed') {
          let scrollParent = el.parentElement, clipped = false;
          while (scrollParent) { const o = getComputedStyle(scrollParent).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { clipped = true; break; } scrollParent = scrollParent.parentElement; }
          if (!clipped) wide.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').slice(0, 2).join('.') : ''} right=${Math.round(r.right)}`);
        }
        if (wide.length > 4) break;
      }
      const h1 = document.querySelector('h1')?.textContent?.trim().slice(0, 60) ?? '';
      const errorBox = document.querySelector('[role=alert]')?.textContent?.trim().slice(0, 120) ?? '';
      const tinyTap = [...document.querySelectorAll('button, a[href], [role=button], input, select')].filter((el) => {
        const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.height < 24 || r.width < 24) && getComputedStyle(el).visibility !== 'hidden';
      }).length;
      return { overflowX, brokenImgs, wide, h1, errorBox, tinyTap };
    });
    const file = `${sizeName}${path.replace(/[^a-z0-9]+/gi, '_')}.png`.slice(0, 120);
    if (sizeName !== 'tablet' || path === '/') await page.screenshot({ path: `${OUT}/${file}`, fullPage: false });
    results.push({ size: sizeName, path, status, ms, ...info, consoleErrors: [...new Set(consoleErrors)], failed: [...new Set(failed)], file });
  }
  await ctx.close();
}
await browser.close();
await db.end();
writeFileSync(`${OUT}/crawl.json`, JSON.stringify(results, null, 2));
for (const r of results) {
  const flags = [];
  if (r.status >= 400 && !/nonsense|does-not-exist/.test(r.path)) flags.push(`HTTP ${r.status}`);
  if (r.consoleErrors.length) flags.push(`console: ${r.consoleErrors.join(' | ')}`);
  if (r.failed.length) flags.push(`requests: ${r.failed.join(' | ')}`);
  if (r.overflowX > 1) flags.push(`sideways scroll ${r.overflowX}px: ${r.wide.join(', ')}`);
  if (r.brokenImgs.length) flags.push(`broken images: ${r.brokenImgs.join(', ')}`);
  if (r.errorBox) flags.push(`alert: ${r.errorBox}`);
  console.log(`${flags.length ? 'LOOK' : 'ok  '} ${r.size.padEnd(7)} ${String(r.ms).padStart(5)}ms ${r.path}  [${r.h1}]${r.tinyTap ? ` tiny-targets:${r.tinyTap}` : ''}${flags.length ? '\n       ' + flags.join('\n       ') : ''}`);
}
