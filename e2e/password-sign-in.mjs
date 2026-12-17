// Browser check of email-and-password sign-in, through the real sign-in page (no session shortcuts).
//
//   E2E_FIRST_ADMIN_EMAIL=manish@suraasa.com E2E_FIRST_ADMIN_PASSWORD=<from the API log> node e2e/password-sign-in.mjs
//
// Run it on a fresh local database right after the API first starts and prints "FIRST ADMIN SIGN-IN".
// It signs in as that admin, chooses a password, gives a sales rep a temporary password from the users page,
// and signs in as the rep. Screenshots go to E2E_SHOTS (default: e2e-shots/).
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ADMIN = process.env.E2E_FIRST_ADMIN_EMAIL;
const TEMP = process.env.E2E_FIRST_ADMIN_PASSWORD;
const SHOTS = process.env.E2E_SHOTS ?? 'e2e-shots';
if (!ADMIN || !TEMP) { console.error('Set E2E_FIRST_ADMIN_EMAIL and E2E_FIRST_ADMIN_PASSWORD.'); process.exit(2); }
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) { console.error('Local copies only.'); process.exit(2); }
mkdirSync(SHOTS, { recursive: true });

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`  ok   ${name}`); }
  catch (e) { results.push(false); console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`); }
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const p = await ctx.newPage();
const pageErrors = [];
p.on('pageerror', (e) => pageErrors.push(e.message));
const shot = (name) => p.screenshot({ path: `${SHOTS}/${name}.png` });

async function signIn(page, email, password) {
  await page.goto(`${BASE}/sign-in`);
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in with email' }).click();
}

const adminPassword = 'river lamp orange 42';
const repEmail = 'sample.rep1@suraasa.com';
let repTemp = '';

console.log(`Password sign-in against ${BASE}`);

await check('Signed-out dashboard redirects and the configured sign-in methods are shown', async () => {
  const page = await ctx.newPage();
  try {
    await page.goto(BASE);
    await page.waitForURL(/\/sign-in$/);
    await page.getByLabel('Work email').waitFor();
    for (const google of [true, false]) {
      const route = '**/api/health/sign-in-options';
      await page.route(route, (req) => req.fulfill({ json: { google } }));
      const loaded = page.waitForResponse((r) => r.url().endsWith('/api/health/sign-in-options'));
      await page.reload();
      await loaded;
      await page.getByRole('button', { name: 'Continue with Google' }).waitFor({ state: google ? 'visible' : 'hidden' });
      await page.getByRole('button', { name: 'Sign in with email' }).waitFor();
      await page.unroute(route);
    }
  } finally { await page.close(); }
});

await check('1. A wrong password is refused with a clear message', async () => {
  await signIn(p, ADMIN, 'not-the-password');
  await p.getByText('That email and password do not match').waitFor();
  await shot('1-wrong-password');
});

await check('2. The first admin signs in with the temporary password and must choose their own', async () => {
  await signIn(p, ADMIN, TEMP);
  await p.waitForURL(/\/change-password$/);
  await p.getByRole('heading', { name: 'Choose your password' }).waitFor();
  await shot('2-choose-password');
});

await check('3. The rest of the CRM stays closed until they do', async () => {
  await p.goto(`${BASE}/records/contacts`);
  await p.waitForURL(/\/change-password$/);
  const r = await p.request.get(`${BASE}/api/records/contacts`);
  if (r.status() !== 403) throw new Error(`API answered ${r.status()}`);
});

await check('4. Choosing a password opens the CRM', async () => {
  await p.getByLabel('Temporary password').fill(TEMP);
  await p.locator('input[name=newPassword]').fill(adminPassword);
  await p.locator('input[name=confirm]').fill(adminPassword);
  await p.getByRole('button', { name: 'Save password' }).click();
  await p.waitForURL(`${BASE}/`);
  await p.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Users and teams' }).waitFor();
  await shot('4-home');
});

await check('5. The admin gives a sales rep a temporary password from the users page', async () => {
  await p.goto(`${BASE}/settings/users`);
  const row = p.locator('tr', { hasText: repEmail });
  await row.getByRole('button', { name: 'Set password' }).click();
  await p.getByRole('button', { name: 'Make temporary password' }).click();
  const box = p.locator('.temp-password');
  await box.waitFor();
  await p.waitForTimeout(400); // let the dialog finish opening before the screenshot
  repTemp = (await box.innerText()).trim();
  if (!/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/.test(repTemp)) throw new Error(`odd password "${repTemp}"`);
  await shot('5-temporary-password');
  await p.getByRole('button', { name: 'Done' }).click();
});

await check('6. The rep signs in with it and chooses their own', async () => {
  const rc = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const rp = await rc.newPage();
  await signIn(rp, repEmail, repTemp);
  await rp.waitForURL(/\/change-password$/);
  await rp.screenshot({ path: `${SHOTS}/6-rep-phone.png` });
  await rp.getByLabel('Temporary password').fill(repTemp);
  await rp.locator('input[name=newPassword]').fill('rep password long one');
  await rp.locator('input[name=confirm]').fill('rep password long one');
  await rp.getByRole('button', { name: 'Save password' }).click();
  await rp.waitForURL(`${BASE}/`);
  await rc.close();
});

await check('Dashboard period is saved to the account', async () => {
  await p.goto(BASE);
  await p.getByRole('button', { name: '90 days', exact: true }).click();
  await p.getByText('Dashboard settings saved.', { exact: true }).waitFor();
  await p.evaluate(() => localStorage.removeItem('crm.home.period'));
});

await check('7. The admin signs out and back in with the password they chose', async () => {
  await p.getByRole('button', { name: 'Your account' }).click();
  await p.getByRole('menuitem', { name: 'Sign out' }).click();
  await p.waitForURL(/\/sign-in/);
  await shot('7-sign-in-page');
  await signIn(p, ADMIN, adminPassword);
  await p.waitForURL(`${BASE}/`);
});

await check('Dashboard period survives sign-out and sign-in without local storage', async () => {
  await p.getByRole('button', { name: '90 days', exact: true, pressed: true }).waitFor();
});

await check('8. No errors in the page', async () => {
  if (pageErrors.length) throw new Error(pageErrors.join(' | '));
});

await browser.close();
const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
