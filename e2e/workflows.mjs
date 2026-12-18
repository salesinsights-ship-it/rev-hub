// Browser checks of the main CRM workflows, against a local or CI copy of the app.
//
//   E2E_DATABASE_URL=postgres://user:pass@127.0.0.1:5432/crm BETTER_AUTH_SECRET=... pnpm e2e
//
// Needs the API and web app running (default http://localhost:3000) on a database that already has
// sample data (pnpm --filter @crm/db sample-data). It signs in by writing a short-lived session row,
// so it refuses to run against anything but a local database.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import pg from 'pg';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const DB = process.env.E2E_DATABASE_URL;
const SECRET = process.env.BETTER_AUTH_SECRET;
const ORG = '00000000-0000-7000-8000-000000000001';
const ADMIN = '00000000-0000-7000-8000-000000000501';
if (!DB || !SECRET) { console.error('Set E2E_DATABASE_URL and BETTER_AUTH_SECRET.'); process.exit(2); }
const host = new URL(DB).hostname;
if (!['127.0.0.1', 'localhost', '[::1]', 'postgres'].includes(host)) { console.error(`Refusing to run against ${host}: local databases only.`); process.exit(2); }

const db = new pg.Client({ connectionString: DB });
await db.connect();
const stamp = Date.now().toString(36);
const sessions = [];
async function sessionFor(userId) {
  const token = randomBytes(24).toString('hex');
  await db.query("UPDATE users SET status = 'active' WHERE id = $1 AND status = 'invited'", [userId]);
  await db.query("INSERT INTO auth_sessions (id, org_id, user_id, token, expires_at) VALUES ($1, $2, $3, $4, NOW() + INTERVAL '1 hour')", [randomUUID(), ORG, userId, token]);
  sessions.push(token);
  const sig = createHmac('sha256', SECRET).update(token).digest('base64');
  return { name: 'better-auth.session_token', value: encodeURIComponent(`${token}.${sig}`), url: BASE };
}

const results = [];
async function check(name, fn) {
  const t = Date.now();
  try { await fn(); results.push([true, name, Date.now() - t]); console.log(`  ok   ${name}`); }
  catch (e) { results.push([false, name, Date.now() - t]); console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`); }
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addCookies([await sessionFor(ADMIN)]);
const p = await ctx.newPage();
const pageErrors = [];
p.on('pageerror', (e) => {
  const path = new URL(p.url()).pathname.replace(/[0-9a-f-]{36}/gi, ':id');
  pageErrors.push(path + ' ' + e.message);
  console.error('Browser error on', path, e.name);
});
const toast = (text) => p.locator('.toast', { hasText: text }).first().waitFor({ timeout: 8000 });

const leadTitle = `E2E lead ${stamp}`;
let leadUrl = '';
let contactName = '';
let dealUrl = '';
console.log(`Workflows against ${BASE}`);

await check('1. Create a lead', async () => {
  await p.goto(`${BASE}/records/leads`);
  await p.getByRole('button', { name: 'New lead' }).click();
  const d = p.getByRole('dialog', { name: 'New lead' });
  await d.getByLabel('Title').fill(leadTitle);
  await d.locator('#f-contactId').fill('a');
  await p.locator('[role=listbox] [role=option]').first().waitFor();
  await d.locator('#f-contactId').press('Enter');
  contactName = await d.locator('#f-contactId').inputValue();
  if (!contactName || contactName === 'a') throw new Error('no contact picked');
  await d.getByLabel('Product of interest').selectOption({ label: 'TDC' });
  await d.getByRole('button', { name: 'Create' }).click();
  await p.waitForURL(/\/records\/leads\/[0-9a-f-]{36}$/);
  await p.getByRole('heading', { name: leadTitle }).waitFor();
  leadUrl = p.url();
});

await check('2. Search for an existing lead', async () => {
  await p.goto(`${BASE}/records/leads`);
  await p.locator('[data-page-search]').fill(stamp);
  await p.waitForURL(new RegExp(`q=${stamp}`));
  await p.locator('tbody a.row-title', { hasText: leadTitle }).waitFor();
  await p.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1, null, { timeout: 5000 }).catch(() => { throw new Error('expected exactly one match'); });
});

await check('3. Edit and save lead information', async () => {
  await p.goto(leadUrl);
  await p.getByRole('button', { name: 'Edit' }).click();
  await p.getByLabel('Status').selectOption('attempting');
  await p.getByRole('button', { name: 'Save changes' }).click();
  await toast('Changes saved');
  await p.reload();
  await p.locator('.record-meta .badge', { hasText: 'Attempting' }).waitFor();
  await p.locator('.timeline', { hasText: 'Attempting' }).waitFor();
});

await check('4. Assign the lead to a team member', async () => {
  await p.getByRole('button', { name: 'Edit' }).click();
  await p.getByRole('region', { name: 'Properties' }).getByLabel('Owner').selectOption({ label: 'Sample Rep One' });
  await p.getByRole('button', { name: 'Save changes' }).click();
  await toast('Changes saved');
  await p.locator('.record-meta', { hasText: 'Owner: Sample Rep One' }).waitFor();
});

await check('5. Qualify the lead and change the deal stage', async () => {
  await p.getByRole('button', { name: 'Qualify and create deal' }).click();
  await p.waitForURL(/\/records\/deals\/[0-9a-f-]{36}$/);
  dealUrl = p.url();
  await p.getByRole('button', { name: 'Edit' }).click();
  await p.getByLabel('Stage').selectOption({ label: 'Discovery call' });
  await p.getByRole('button', { name: 'Save changes' }).click();
  await toast('Changes saved');
  await p.reload();
  await p.locator('.record-meta .badge', { hasText: 'Discovery call' }).waitFor();
  await p.locator('.timeline li.stage', { hasText: 'Discovery call' }).waitFor();
});

await check('6. Add an activity (task) to the record', async () => {
  await p.goto(dealUrl);
  await p.getByLabel('Task', { exact: true }).fill(`Send proposal ${stamp}`);
  await p.getByLabel('Type').selectOption('email');
  await p.getByRole('button', { name: 'Add task' }).click();
  await toast('Task added');
  await p.locator('.task', { hasText: `Send proposal ${stamp}` }).waitFor();
});

await check('7. Schedule and complete a follow-up', async () => {
  await p.goto(`${BASE}/tasks`);
  const subject = `Follow up ${stamp}`;
  await p.getByLabel('Task', { exact: true }).fill(subject);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  await p.getByLabel('Due date').fill(today);
  await p.getByLabel('Due time').fill('23:59');
  await p.getByRole('button', { name: 'Add task' }).click();
  await toast('Task added');
  await p.getByRole('tab', { name: /Today/ }).click();
  const row = p.locator('.task', { hasText: subject });
  await row.waitFor();
  await row.getByRole('checkbox').click();
  await toast('Task done');
  await p.reload();
  await p.getByRole('tab', { name: /Done/ }).click();
  await p.locator('.task.done', { hasText: subject }).waitFor();
});

await check('8. Filter, sort and paginate records', async () => {
  await p.goto(`${BASE}/records/contacts`);
  await p.locator('tbody a.row-title').first().waitFor();
  await p.getByLabel('Designation', { exact: true }).selectOption('Principal');
  await p.waitForURL(/designation=Principal/);
  await p.reload();
  await p.waitForFunction(() => [...document.querySelectorAll('tbody tr td:nth-child(5)')].length > 0 && [...document.querySelectorAll('tbody tr td:nth-child(5)')].every((td) => td.textContent === 'Principal'), null, { timeout: 8000 });
  await p.locator('tbody tr').first().waitFor();
  const designations = await p.locator('tbody tr td:nth-child(5)').allInnerTexts();
  if (!designations.length || designations.some((d) => d !== 'Principal')) throw new Error('filter not applied');
  await p.getByRole('button', { name: 'Email', exact: true }).click();
  await p.waitForURL(/sort=email&dir=asc/);
  const before = await p.locator('.table-foot span').first().innerText();
  await p.getByRole('button', { name: 'Next', exact: true }).click();
  await p.waitForURL(/offset=50/);
  await p.waitForFunction(() => document.querySelector('.table-foot span')?.textContent?.startsWith('51'), null, { timeout: 8000 })
    .catch(() => { throw new Error(`pager did not move from ${before}`); });
});

await check('9. View associated contacts and school branches', async () => {
  await p.goto(dealUrl);
  const linked = p.getByRole('region', { name: 'Linked records' });
  const contactLink = linked.locator('.related-group', { hasText: 'Contacts' }).getByRole('link', { name: contactName });
  await contactLink.first().waitFor();
  await contactLink.first().click();
  await p.waitForURL(/\/records\/contacts\//);
  await p.getByRole('region', { name: 'Linked records' }).locator('a', { hasText: leadTitle }).first().waitFor();
});

await check('10a. Invalid form submission is explained', async () => {
  await p.goto(`${BASE}/records/contacts`);
  await p.locator('tbody a.row-title').first().waitFor();
  await p.keyboard.press('n');
  const d = p.getByRole('dialog', { name: 'New contact' });
  await d.getByLabel('Email').fill('not-an-email');
  await d.getByRole('button', { name: 'Create' }).click();
  const invalid = await d.getByLabel('Email').evaluate((el) => !el.checkValidity());
  if (!invalid) throw new Error('browser accepted an invalid email');
  await d.getByLabel('Email').fill(`dup.${stamp}@example`);
  await d.getByRole('button', { name: 'Create' }).click();
  await d.locator('.alert-danger').waitFor();
  await d.locator('[data-save-error]:focus').waitFor({ timeout: 5000 });
  const refuse = p.waitForEvent('dialog', { timeout: 4000 }).then(popup => popup.dismiss());
  await Promise.all([refuse, p.keyboard.press('Escape')]);
  if (!(await d.isVisible())) throw new Error('Discarded a draft without approval');
  const discard = p.waitForEvent('dialog', { timeout: 4000 }).then(popup => popup.accept());
  await Promise.all([discard, d.getByRole('button', { name: 'Close', exact: true }).click()]);
  await d.waitFor({ state: 'hidden', timeout: 3000 });
});

await check('10b. Closing a deal as won asks for amount and date', async () => {
  await p.goto(dealUrl);
  await p.getByRole('button', { name: 'Edit' }).click();
  await p.getByLabel('Stage').selectOption({ label: 'Closed won' });
  await p.getByRole('button', { name: 'Save changes' }).click();
  await p.locator('.alert-danger', { hasText: /amount and close date/i }).waitFor();
  p.once('dialog', popup => popup.accept());
  await p.getByRole('button', { name: 'Cancel' }).click();
});

await check('10c. A failed request shows an error with Try again', async () => {
  await p.route('**/api/records/leads?*', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"Database unavailable"}' }));
  await p.goto(`${BASE}/records/leads`);
  await p.locator('.alert-danger', { hasText: 'Database unavailable' }).waitFor();
  await p.unroute('**/api/records/leads?*');
  await p.getByRole('button', { name: 'Try again' }).click();
  await p.locator('tbody a.row-title').first().waitFor();
});

await check('Access: a sales rep cannot edit a record they do not own', async () => {
  const [rep] = (await db.query("SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.name = 'Sales Rep' LIMIT 1")).rows;
  if (!rep) throw new Error('no Sales Rep user in the sample data');
  const [row] = (await db.query('SELECT id FROM contacts WHERE owner_id <> $1 AND deleted_at IS NULL LIMIT 1', [rep.id])).rows;
  const repCtx = await browser.newContext();
  await repCtx.addCookies([await sessionFor(rep.id)]);
  const rp = await repCtx.newPage();
  await rp.goto(`${BASE}/records/contacts/${row.id}`);
  await rp.locator('h1').first().waitFor();
  if (await rp.getByRole('button', { name: 'Edit' }).count()) throw new Error('rep sees Edit on a record they do not own');
  const res = await rp.request.patch(`${BASE}/api/records/contacts/${row.id}`, { data: { designation: 'Principal' } });
  if (res.status() !== 403) throw new Error(`API allowed the edit: ${res.status()}`);
  await repCtx.close();
});

await check('A contact edit survives reload and a new database read', async () => {
  const created = await p.request.post(`${BASE}/api/records/contacts`, { data: { firstName: 'Persistence', lastName: stamp, linkedinUrl: 'https://www.linkedin.com/in/revhub-test', mobile: '+919876500123', email: `persist-${stamp}@example.test` } });
  if (!created.ok()) throw new Error('Could not create the test contact');
  const { id } = await created.json();
  await p.goto(`${BASE}/records/contacts/${id}`);
  await p.getByRole('button', { name: 'Edit' }).click();
  await p.locator('#f-firstName').fill('SavedContact');
  await p.getByRole('button', { name: 'Save changes' }).click();
  await toast('Changes saved');
  await p.reload();
  await p.getByRole('heading', { name: `SavedContact ${stamp}` }).waitFor({ timeout: 8000 });
  const saved = await db.query('SELECT first_name FROM contacts WHERE id = $1', [id]);
  if (saved.rows[0]?.first_name !== 'SavedContact') throw new Error('Contact edit missing in database');
});

await check('Contact profile shortcuts and attachment selection without sending', async () => {
  const wa = await p.locator('.record-meta a[data-channel=WhatsApp]').getAttribute('href', { timeout: 5000 });
  const linked = await p.locator('.record-meta a[data-channel=LinkedIn]').getAttribute('href', { timeout: 5000 });
  if (wa !== 'https://wa.me/919876500123' || linked !== 'https://www.linkedin.com/in/revhub-test') throw new Error('Incorrect contact links');
  const id = new URL(p.url()).pathname.split('/').pop();
  const batch = await p.request.post(`${BASE}/api/email/batches`, { data: { ids: [id] } });
  if (!batch.ok()) throw new Error('Draft did not open');
  await p.goto(`${BASE}/email/send/${(await batch.json()).id}`);
  const file = p.locator('input[type=file]');
  await file.setInputFiles({ name: 'Guide.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 example') });
  await p.getByRole('button', { name: 'Remove Guide.pdf' }).click();
  if (await p.getByText('Guide.pdf', {exact: true}).count()) throw new Error('Attachment not removed');
  await file.setInputFiles({ name: 'bad.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('example') });
  await p.getByText(/Files were not added/).waitFor({ timeout: 5000 });
});

await check('Save and reuse template attachments without modifying the original on send', async () => {
  const draft = p.url();
  const name = 'Handout ' + stamp;
  await p.goto(BASE + '/email/templates/new');
  await p.getByPlaceholder('For example: TDC introduction').fill(name);
  await p.locator('input[maxlength="300"]').fill('School guide');
  await p.locator('textarea.em-body').fill('Please find the guide attached.');
  await p.locator('input[type=file]').setInputFiles({ name: 'Handout.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 example') });
  await p.getByRole('button', { name: 'Save template' }).click();
  await p.locator('.em-row-title').filter({ hasText: name }).click();
  const remove = p.getByRole('button', { name: 'Remove Handout.pdf' });
  await remove.waitFor();
  const editor = p.url();
  await p.goto(draft);
  await p.locator('select').filter({ has: p.locator('option', { hasText: name }) }).first().selectOption({ label: name });
  await remove.click();
  await p.goto(editor);
  await remove.waitFor();
});

await check('Saved columns and filters survive a fresh page without browser storage', async () => {
  await p.goto(`${BASE}/records/contacts`);
  await p.locator('tbody a.row-title').first().waitFor();
  await p.getByRole('button', { name: /^Columns/ }).click();
  const saved = p.waitForResponse(r => r.url().endsWith('/contacts/columns') && r.request().method() === 'PUT');
  await p.getByRole('checkbox', { name: 'Last activity' }).check();
  if (!(await saved).ok()) throw new Error('Column save was rejected');
  await p.getByRole('button', { name: /^Columns/ }).click();
  await p.getByLabel('Designation', { exact: true }).selectOption('Principal');
  await p.waitForURL(/designation=Principal/);
  await p.getByLabel('Saved view', { exact: true }).selectOption('__save');
  const title = `Persistence ${stamp}`;
  await p.getByLabel(/New view name/).fill(title);
  await p.getByRole('button', { name: 'Save new view' }).click();
  await p.waitForURL(/viewId=/);
  await p.evaluate(() => localStorage.removeItem('crm.columns.contacts'));
  await p.goto(`${BASE}/records/contacts`);
  await p.getByRole('columnheader', { name: /Last activity/i }).waitFor({ timeout: 8000 });
  await p.getByLabel('Saved view', { exact: true }).selectOption({ label: title });
  await p.waitForURL(/designation=Principal/);
});

await check('Dashboard stage opens the related filtered deals', async () => {
  await p.goto(BASE);
  const link = p.locator('.barlist a[href*="deals?af="]').first();
  await link.waitFor({ timeout: 12000 });
  const count = Number((await link.locator('small').innerText()).split(' ')[0]);
  await link.click();
  await p.waitForURL(/records\/deals\?af=/, { timeout: 8000 });
  await p.locator('tbody a.row-title').first().waitFor({ timeout: 8000 });
  await p.getByText(count + ' matching', { exact: true }).waitFor({ timeout: 5000 });
});

await check('Contact identity, email and shortcuts share a row in both densities', async () => {
  await p.goto(BASE + '/records/contacts');
  await p.locator('.contact-identity .row-title').first().waitFor();
  for (const dense of [false, true]) {
    const toggle = p.getByRole('button', { name: 'Compact', exact: true });
    if ((await toggle.getAttribute('aria-pressed')) !== String(dense)) await toggle.click();
    const aligned = await p.locator('.contact-identity').evaluateAll(cells => {
      const center = el => { const box = el.getBoundingClientRect(); return box.y + box.height / 2; };
      const first = cells[0].querySelector('.rh-channels').getBoundingClientRect().right;
      return cells.every(cell => {
        const links = cell.querySelector('.rh-channels');
        const row = cell.closest('tr');
        return Math.abs(links.getBoundingClientRect().right - first) <= 1 &&
          [links, cell.querySelector('.row-title'), ...row.cells].every(el => Math.abs(center(el) - center(row)) <= 1);
      });
    });
    if (!aligned) throw new Error('Misaligned contact cells');
  }
  await p.getByRole('button', { name: 'Compact', exact: true }).click();
});

await check('Search, empty results, keyboard selection and compact density persist', async () => {
  await p.goto(BASE + '/records/contacts');
  const picker = p.locator('select[aria-label="Disposition"]');
  await picker.click({ timeout: 6000 });
  const search = p.locator('.choice-menu input');
  await search.fill('NoSuchStatus', { timeout: 4000 });
  await p.getByText('No matches. Try a shorter search.').waitFor({ timeout: 3000 });
  await search.fill('Verified');
  await search.press('Enter');
  await p.waitForURL(/leadStatus=Verified/, { timeout: 5000 });
  if (await picker.getAttribute('data-hue') !== 'green') throw new Error('Selection lost its color');
  await picker.click();
  await p.locator('.choice-menu [role=option]').first().click();
  await p.locator('.records-grid').waitFor();
  await p.getByRole('button', { name: 'Compact', exact: true }).click();
  await p.reload();
  await p.locator('.records-grid[data-dense=true]').waitFor({ timeout: 5000 });
});

await check('Escape closes a picker without dismissing the new lead dialog', async () => {
  await p.goto(BASE + '/records/leads?new=1');
  const modal = p.getByRole('dialog', { name: 'New lead' });
  await modal.locator('#f-status').press('Enter', { timeout: 5000 });
  await modal.locator('.choice-menu').waitFor({ timeout: 3000 });
  await p.keyboard.press('Escape');
  await modal.locator('.choice-menu').waitFor({ state: 'hidden', timeout: 3000 });
  if (!(await modal.isVisible())) throw new Error('Escape closed the parent dialog');
});

await check('Theme persists and system mode follows changes', async () => {
  await p.goto(BASE);
  await p.getByRole('button', { name: /Theme: system/ }).click({ timeout: 5000 });
  await p.reload();
  await p.locator('html[data-theme=dark]').waitFor({ timeout: 3000 });
  await p.getByRole('button', { name: /Theme: dark/ }).click();
  await p.getByRole('button', { name: /Theme: light/ }).click();
  for (const colorScheme of ['dark', 'light']) {
    await p.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await p.locator('html[data-theme=' + colorScheme + ']').waitFor({ timeout: 3000 });
  }
});

await check('Contacts refreshes a queued email to Sent without reloading the page', async () => {
  let status = 'Queued';
  const progress = await ctx.newPage();
  const counts = { sent: 0, queued: 2, sending: 0, failed: 0, replied: 0, skipped: 0, cancelled: 0 };
  const batch = { id: 'mock-batch', status: 'sending', counts, createdAt: new Date().toISOString() };
  await progress.route('**/api/email/batches/mock-batch**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/continue')) {
      status = 'Sent';
      counts.sent = 1;
      counts.queued = 1;
    }
    const json = url.pathname.endsWith('/recipients')
      ? [{ contactId: 'sample', name: 'Sample', status: status.toLowerCase() }, { contactId: 'second', name: 'Second', status: 'queued' }]
      : batch;
    return route.fulfill({ json });
  });
  const pattern = '**/api/records/contacts?*';
  await p.route(pattern, async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.rows[0].emailDisposition = status;
    await route.fulfill({ response, json });
  });
  try {
    await p.goto(BASE + '/records/contacts');
    await p.locator('.rh-mail-status[data-state="Queued"]').first().waitFor({ timeout: 5000 });
    await progress.goto(BASE + '/email/send/mock-batch');
    await progress.locator('tbody tr').first().getByText('Sent', { exact: true }).waitFor({ timeout: 8000 });
    await p.locator('.rh-mail-status[data-state="Sent"]').first().waitFor({ timeout: 5000 });
    await p.getByRole('button', { name: /^Columns/ }).click();
    const saved = p.waitForResponse(r => r.url().endsWith('/contacts/columns') && r.request().method() === 'PUT');
    await p.getByRole('checkbox', { name: 'Email disposition' }).check();
    if (!(await saved).ok()) throw new Error('Email column save was rejected');
    await p.evaluate(() => localStorage.removeItem('crm.columns.contacts'));
    await p.reload();
    await p.getByRole('columnheader', { name: 'Email disposition' }).waitFor({ timeout: 5000 });
    await p.locator('tbody tr').first().getByText('Sent', { exact: true }).waitFor({ timeout: 5000 });
  } finally { await progress.close(); await p.unroute(pattern); }
});

await check('Database hygiene is readable at desktop, tablet and mobile widths', async () => {
  await p.goto(BASE + '/settings/hygiene');
  await p.getByText(/PostgreSQL [0-9]+[.]/).first().waitFor({ timeout: 10000 });
  const run = p.getByRole('button', { name: 'Run health check' });
  await p.getByRole('button', { name: 'Show migrations' }).click();
  for (const width of [1440, 820, 390]) {
    await p.setViewportSize({ width, height: 850 });
    await p.evaluate(() => window.scrollTo(0, 0));
    await p.waitForFunction(() => document.fonts.status === 'loaded');
    const errors = await p.locator('.hygiene-page').evaluate(el => {
      const heading = el.querySelector('h1').getBoundingClientRect();
      const bar = document.querySelector('.topbar')?.getBoundingClientRect();
      return [
        bar && heading.top < bar.bottom - 1 && 'covered heading',
        document.documentElement.scrollWidth > innerWidth + 1 && 'page overflow',
        ...Array.from(el.querySelectorAll('.stat, .stat .sub, .page-actions, .props dd')).map(x =>
          x.scrollWidth > x.clientWidth + 2 && x.className),
      ].filter(Boolean);
    });
    if (errors.length) throw new Error(width + 'px ' + errors.join(', '));
  }
  const refresh = p.waitForResponse(r => r.url().endsWith('/api/hygiene') && r.request().method() === 'GET');
  await run.click();
  if (!(await refresh).ok()) throw new Error('Read-only health check failed');
  await p.setViewportSize({ width: 1440, height: 900 });
});

await check('No uncaught errors in the browser', async () => { if (pageErrors.length) throw new Error(pageErrors.join(' | ')); });

await browser.close();
for (const t of sessions) await db.query('DELETE FROM auth_sessions WHERE token = $1', [t]);
await db.end();
const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed} of ${results.length} passed.`);
process.exit(failed ? 1 : 0);
