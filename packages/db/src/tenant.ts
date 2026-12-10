// Org isolation lives here. Every read and write the application makes goes through a TenantDb
// that always adds `org_id = ?` itself (no database row-level security is needed for that).
// Code outside this package cannot import drizzle or pg directly (see eslint.config.mjs),
// so it cannot skip the filter. Cross-org tests in tenant.test.ts and the API tests prove it.
import { and, count, eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Db } from './client';
import { organizations } from './schema';

export type OrgTable = PgTable & { orgId: PgColumn };

export class TenantDb {
  constructor(private readonly db: Db, readonly orgId: string) {
    if (!orgId) throw new Error('TenantDb needs an org id');
  }

  private scope(table: OrgTable, where?: SQL): SQL {
    const own = eq(table.orgId, this.orgId);
    return where ? (and(own, where) as SQL) : own;
  }

  /** SELECT * FROM table WHERE org_id = this org [AND where]. */
  select<T extends OrgTable>(table: T, where?: SQL) {
    // (from<T> with a cast only satisfies a drizzle type check that cannot judge a generic table.)
    return this.db.select().from<T>(table as never).where(this.scope(table, where));
  }

  /** SELECT chosen expressions FROM table WHERE org_id = this org [AND where]; for reports (group by, sums). */
  selectFields<T extends OrgTable, F extends Record<string, SQL | PgColumn>>(table: T, fields: F, where?: SQL) {
    return this.db.select(fields as never).from(table as PgTable).where(this.scope(table, where));
  }

  /** This org's own row (organizations is the tenant root, so it is matched by id). */
  async org() {
    const [o] = await this.db.select().from(organizations).where(eq(organizations.id, this.orgId)).limit(1);
    return o ?? null;
  }

  /** SELECT COUNT(*) with the same org filter. */
  async count<T extends OrgTable>(table: T, where?: SQL): Promise<number> {
    const [r] = await this.db.select({ n: count() }).from(table as PgTable).where(this.scope(table, where));
    return Number(r?.n ?? 0);
  }

  /** Inside a transaction: waits for, then holds until the transaction ends, a lock named by this org and `key`.
   *  Two writers that take the same lock run one after the other (used to stop duplicate records racing in). */
  async lock(key: string): Promise<void> {
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${this.orgId + ':' + key}))`);
  }

  /** Raw SQL for queries the helpers above cannot express (joins, UPDATE ... FROM VALUES). The org filter is NOT added
   *  automatically: every statement must say org_id = ${t.orgId} itself (email.ts does, and its tests check it). */
  execute(q: SQL) {
    return this.db.execute(q);
  }

  /** Runs fn inside one database transaction, still scoped to this org. */
  transaction<R>(fn: (t: TenantDb) => Promise<R>): Promise<R> {
    return this.db.transaction((tx) => fn(new TenantDb(tx as unknown as Db, this.orgId)));
  }

  /** INSERT; org_id is always set to this org, whatever the caller passed. */
  insert<T extends OrgTable>(table: T, values: Record<string, unknown> | Record<string, unknown>[]) {
    const rows = (Array.isArray(values) ? values : [values]).map((v) => ({ ...v, orgId: this.orgId }));
    return this.db.insert(table as PgTable).values(rows as never);
  }

  /** UPDATE ... WHERE org_id = this org AND where. org_id itself can never be changed. */
  update<T extends OrgTable>(table: T, set: Record<string, unknown>, where: SQL) {
    const { orgId: _ignored, ...rest } = set;
    return this.db.update(table as PgTable).set(rest as never).where(this.scope(table, where));
  }

  /** DELETE ... WHERE org_id = this org AND where. A where clause is required. */
  delete<T extends OrgTable>(table: T, where: SQL) {
    return this.db.delete(table as PgTable).where(this.scope(table, where));
  }
}
