// Made-up sample data for local development and speed checks. Never run against the live database:
// the CLI refuses any host other than localhost. Every record is marked "Sample data" and uses
// example.com addresses, so it can be told apart and removed.
import { and, eq, inArray, isNull, like } from 'drizzle-orm';
import { createDb } from './client';
import { newId } from './ids';
import {
  associations, contacts, deals, dealStageHistory, leads, pipelineStages, pipelines, products, schoolBranches,
  schoolGroups, teamMembers, teams, userRoles, users,
} from './schema';
import { TenantDb } from './tenant';

export const SUR = '00000000-0000-7000-8000-000000000001';
const DETAIL = 'Sample data';
const FIRST = ['Aarav', 'Ananya', 'Rohan', 'Priya', 'Vikram', 'Neha', 'Arjun', 'Kavya', 'Rahul', 'Sneha', 'Aditya', 'Pooja', 'Karan', 'Isha', 'Siddharth', 'Meera', 'Nikhil', 'Divya', 'Manoj', 'Fatima', 'Imran', 'Gurpreet', 'Lakshmi', 'Suresh', 'Anjali'];
const LAST = ['Sharma', 'Verma', 'Iyer', 'Reddy', 'Nair', 'Gupta', 'Khan', 'Singh', 'Patel', 'Mehta', 'Rao', 'Das', 'Joshi', 'Menon', 'Kulkarni', 'Banerjee', 'Chopra', 'Pillai', 'Shah', 'Fernandes'];
const PLACES: [string, string, string][] = [['Delhi', 'Delhi', '1100'], ['Mumbai', 'Maharashtra', '4000'], ['Pune', 'Maharashtra', '4110'], ['Bengaluru', 'Karnataka', '5600'], ['Chennai', 'Tamil Nadu', '6000'], ['Hyderabad', 'Telangana', '5000'], ['Kolkata', 'West Bengal', '7000'], ['Jaipur', 'Rajasthan', '3020'], ['Lucknow', 'Uttar Pradesh', '2260'], ['Noida', 'Uttar Pradesh', '2013'], ['Ahmedabad', 'Gujarat', '3800'], ['Kochi', 'Kerala', '6820'], ['Indore', 'Madhya Pradesh', '4520'], ['Chandigarh', 'Chandigarh', '1600'], ['Dubai', 'Dubai', '']];
const SCHOOL_WORDS = ['Global', 'International', 'Public', 'Modern', 'Heritage', 'Valley', 'Springdales', 'Greenwood', 'Sunrise', 'Little Flower', 'St. Mary’s', 'Vidya', 'Gyan', 'Bal Bharati', 'Lotus'];
const BOARDS = ['CBSE', 'ICSE', 'IB', 'Cambridge', 'State'];
const DESIG = ['Principal', 'School Head', 'Vice Principal', 'HR Head', 'MD', 'CEO', 'Director', 'Trustee', 'Other'];
const SOURCES = ['Webinar', 'Referral', 'Event', 'Cold outreach', 'Web form', 'Partner'];
const LOST = ['Budget', 'Went with a competitor', 'No response', 'Timing'];

/** Small deterministic random generator, so two runs give the same data. */
function rng(seed = 42) {
  let s = seed >>> 0;
  const next = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(a: readonly T[]) => a[Math.floor(next() * a.length)] };
}

async function batches<T>(rows: T[], size: number, fn: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += size) await fn(rows.slice(i, i + size));
}

export interface SampleCounts { groups: number; branches: number; contacts: number; leads: number; deals: number }

export async function loadSampleData(t: TenantDb, n: Partial<SampleCounts> = {}, log: (m: string) => void = () => {}) {
  const c: SampleCounts = { groups: 30, branches: 300, contacts: 2000, leads: 300, deals: 200, ...n };
  const r = rng();
  const now = Date.now();
  const daysAgo = (d: number) => new Date(now - d * 86_400_000);

  // Sample sales team: three reps and a sales manager (invited, they cannot sign in without a real Google account).
  const team = (await t.select(teams, eq(teams.name, 'Sample team')).limit(1))[0]?.id ?? newId();
  const people = [['Sample Manager', 'sample.manager', '00000000-0000-7000-8000-000000000403'], ['Sample Rep One', 'sample.rep1', '00000000-0000-7000-8000-000000000405'], ['Sample Rep Two', 'sample.rep2', '00000000-0000-7000-8000-000000000405'], ['Sample Rep Three', 'sample.rep3', '00000000-0000-7000-8000-000000000405']];
  const ownerIds: string[] = [];
  for (const [name, handle, roleId] of people) {
    const email = `${handle}@suraasa.com`;
    let [u] = await t.select(users, eq(users.email, email)).limit(1);
    if (!u) {
      await t.insert(users, { id: newId(), email, name, status: 'invited' });
      [u] = await t.select(users, eq(users.email, email)).limit(1);
      await t.insert(userRoles, { userId: u.id, roleId });
    }
    ownerIds.push(u.id);
  }
  if ((await t.count(teams, eq(teams.id, team))) === 0) {
    await t.insert(teams, { id: team, name: 'Sample team', managerUserId: ownerIds[0] });
    await t.insert(teamMembers, ownerIds.map((userId) => ({ teamId: team, userId })));
  }
  const owner = () => ownerIds[r.int(ownerIds.length)];
  const base = { originalSourceDetail: DETAIL, props: {} };

  const groupRows = Array.from({ length: c.groups }, (_, i) => ({ ...base, id: newId(), name: `${r.pick(SCHOOL_WORDS)} Schools Group ${i + 1}`, websiteDomain: `group${i + 1}.example.com`, ownerId: owner(), originalSource: r.pick(SOURCES), createdAt: daysAgo(400 - i), updatedAt: daysAgo(r.int(60)) }));
  await batches(groupRows, 500, (b) => t.insert(schoolGroups, b));
  log(`${groupRows.length} school groups`);

  const branchRows = Array.from({ length: c.branches }, (_, i) => {
    const [city, state, pin] = r.pick(PLACES);
    const g = r.next() < 0.6 ? groupRows[r.int(groupRows.length)] : null;
    return {
      ...base, id: newId(), schoolName: g ? g.name.replace(/ Group \d+$/, '') : `${r.pick(SCHOOL_WORDS)} School ${i + 1}`, branchName: `${city} ${i + 1}`,
      schoolGroupId: g?.id ?? null, city, state, pinCode: pin ? `${pin}${String(r.int(100)).padStart(2, '0')}` : null, country: city === 'Dubai' ? 'AE' : 'IN',
      board: r.pick(BOARDS), phone: `+9111${String(10_000_000 + i).slice(-8)}`, websiteDomain: `school${i + 1}.example.com`, ownerId: owner(),
      originalSource: r.pick(SOURCES), createdAt: daysAgo(380 - (i % 360)), updatedAt: daysAgo(r.int(60)),
    };
  });
  await batches(branchRows, 500, (b) => t.insert(schoolBranches, b));
  for (const g of groupRows) await t.update(schoolGroups, { branchCount: branchRows.filter((b) => b.schoolGroupId === g.id).length }, eq(schoolGroups.id, g.id));
  log(`${branchRows.length} school branches`);

  const contactRows = Array.from({ length: c.contacts }, (_, i) => {
    const f = r.pick(FIRST), l = r.pick(LAST);
    return {
      ...base, id: newId(), firstName: f, lastName: l, email: `${f}.${l}.${i + 1}@example.com`.toLowerCase(), mobile: `+919${String(100_000_000 + i).slice(-9)}`,
      designation: r.pick(DESIG), lifecycleStage: r.pick(['Subscriber', 'Lead', 'Marketing qualified', 'Sales qualified', 'Opportunity', 'Customer']),
      primaryBranchId: branchRows[r.int(branchRows.length)]?.id ?? null, ownerId: owner(), originalSource: r.pick(SOURCES),
      createdAt: daysAgo(365 - (i % 365)), updatedAt: daysAgo(r.int(90)), lastActivityAt: r.next() < 0.7 ? daysAgo(r.int(30)) : null,
    };
  });
  await batches(contactRows, 1000, (b) => t.insert(contacts, b));
  log(`${contactRows.length} contacts`);

  const prods = await t.select(products);
  const leadRows = Array.from({ length: c.leads }, () => {
    const ct = contactRows[r.int(contactRows.length)];
    const status = r.pick(['new', 'new', 'attempting', 'connected', 'qualified', 'disqualified'] as const);
    return { ...base, id: newId(), title: `${ct.firstName} ${ct.lastName}: ${r.pick(['Webinar sign-up', 'Demo request', 'Event visit', 'Referral'])}`, contactId: ct.id, branchId: ct.primaryBranchId, productId: r.pick(prods).id, status, disqualifyReason: status === 'disqualified' ? r.pick(LOST) : null, ownerId: owner(), originalSource: r.pick(SOURCES), createdAt: daysAgo(r.int(120)), updatedAt: daysAgo(r.int(30)) };
  });
  await batches(leadRows, 1000, (b) => t.insert(leads, b));
  log(`${leadRows.length} leads`);

  const ps = await t.select(pipelines, isNull(pipelines.archivedAt));
  const stages = await t.select(pipelineStages, and(inArray(pipelineStages.pipelineId, ps.map((p) => p.id)), isNull(pipelineStages.archivedAt)));
  const dealRows: Record<string, unknown>[] = [];
  const history: Record<string, unknown>[] = [];
  const links: Record<string, unknown>[] = [];
  for (let i = 0; i < c.deals; i++) {
    const p = r.pick(ps);
    const st = stages.filter((s) => s.pipelineId === p.id).sort((a, b) => a.position - b.position);
    const s = r.pick(st);
    const b = r.pick(branchRows);
    const amount = (r.int(40) + 5) * 10_000;
    const entered = daysAgo(r.int(45));
    const id = newId();
    dealRows.push({
      ...base, id, name: `${b.schoolName}, ${b.branchName}: ${p.name}`, pipelineId: p.id, stageId: s.id, amount, currency: 'INR', amountInr: amount,
      quantity: r.int(80) + 10, closeDate: new Date(now + (r.int(120) - 30) * 86_400_000).toISOString().slice(0, 10), probability: s.probability,
      lostReason: s.state === 'lost' ? r.pick(LOST) : null, stageEnteredAt: entered, closedAt: s.state === 'open' ? null : entered,
      ownerId: owner(), originalSource: r.pick(SOURCES), createdAt: daysAgo(60 + r.int(60)), updatedAt: entered,
    });
    history.push({ id: newId(), dealId: id, pipelineId: p.id, toStageId: s.id, enteredAt: entered });
    links.push({ id: newId(), associationTypeId: '00000000-0000-7000-8000-000000000611', fromType: 'deal', fromId: id, toType: 'school_branch', toId: b.id, isPrimary: true });
    const ct = contactRows.find((x) => x.primaryBranchId === b.id);
    if (ct) links.push({ id: newId(), associationTypeId: '00000000-0000-7000-8000-000000000621', fromType: 'deal', fromId: id, toType: 'contact', toId: ct.id, isPrimary: false });
  }
  await batches(dealRows, 1000, (b) => t.insert(deals, b));
  await batches(history, 1000, (b) => t.insert(dealStageHistory, b));
  await batches(links, 1000, (b) => t.insert(associations, b));
  log(`${dealRows.length} deals`);
  return c;
}

/** Removes everything loadSampleData made (records marked "Sample data", the sample team and users). */
export async function removeSampleData(t: TenantDb) {
  const sampleDeals = (await t.select(deals, eq(deals.originalSourceDetail, DETAIL))).map((d) => d.id);
  if (sampleDeals.length) {
    await batches(sampleDeals, 1000, (b) => t.delete(associations, inArray(associations.fromId, b)));
    await batches(sampleDeals, 1000, (b) => t.delete(dealStageHistory, inArray(dealStageHistory.dealId, b)));
  }
  await t.delete(deals, eq(deals.originalSourceDetail, DETAIL));
  await t.delete(leads, eq(leads.originalSourceDetail, DETAIL));
  await t.delete(contacts, eq(contacts.originalSourceDetail, DETAIL));
  await t.delete(schoolBranches, eq(schoolBranches.originalSourceDetail, DETAIL));
  await t.delete(schoolGroups, eq(schoolGroups.originalSourceDetail, DETAIL));
  await t.delete(teams, eq(teams.name, 'Sample team'));
  const sampleUsers = await t.select(users, like(users.email, 'sample.%@suraasa.com'));
  if (sampleUsers.length) {
    const ids = sampleUsers.map((u) => u.id);
    await t.delete(userRoles, inArray(userRoles.userId, ids));
    await t.delete(users, inArray(users.id, ids));
  }
}

/** CLI: node dist/sample-data.js [--contacts=50000] [--remove]. Local databases only. */
async function cli() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL to your local database');
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '::1', 'postgres'].includes(host)) throw new Error(`Refusing to load sample data into ${host}: local databases only`);
  const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
  const { db, pool } = createDb(url);
  const t = new TenantDb(db, SUR);
  try {
    if (process.argv.includes('--remove')) { await removeSampleData(t); console.log('Sample data removed'); return; }
    const counts: Partial<SampleCounts> = {};
    for (const k of ['groups', 'branches', 'contacts', 'leads', 'deals'] as const) if (arg(k)) counts[k] = Number(arg(k));
    const started = Date.now();
    await loadSampleData(t, counts, (m) => console.log(`added ${m}`));
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) cli().catch((e) => { console.error(e.message ?? e); process.exit(1); });
