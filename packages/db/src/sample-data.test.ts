import { afterAll, beforeAll, expect, it } from 'vitest';
import { contacts, deals, schoolGroups, users } from './schema';
import { loadSampleData, removeSampleData, SUR } from './sample-data';
import { TenantDb } from './tenant';
import { freshDatabase } from './test-db';

let env: Awaited<ReturnType<typeof freshDatabase>>;
beforeAll(async () => { env = await freshDatabase(); });
afterAll(async () => { await env?.drop(); });

it('loads made-up records and removes all of them again', async () => {
  const t = new TenantDb(env.db, SUR);
  const before = await t.count(users);
  await loadSampleData(t, { groups: 3, branches: 10, contacts: 50, leads: 10, deals: 8 });
  expect(await t.count(contacts)).toBe(50);
  expect(await t.count(deals)).toBe(8);
  const groups = await t.select(schoolGroups);
  expect(groups.reduce((a, g) => a + g.branchCount, 0)).toBeLessThanOrEqual(10);
  await removeSampleData(t);
  expect(await t.count(contacts)).toBe(0);
  expect(await t.count(deals)).toBe(0);
  expect(await t.count(users)).toBe(before);
});
