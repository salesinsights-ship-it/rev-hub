// Org isolation lives here. MySQL has no row-level security, so every read and write the
// application makes goes through a TenantDb that always adds `org_id = ?` itself.
// Code outside this package cannot import drizzle or mysql2 directly (see eslint.config.mjs),
// so it cannot skip the filter. Cross-org tests in tenant.test.ts and the API tests prove it.
import { and, eq, type SQL } from 'drizzle-orm';
import type { MySqlColumn, MySqlTable } from 'drizzle-orm/mysql-core';
import type { Db } from './client';

export type OrgTable = MySqlTable & { orgId: MySqlColumn };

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
    return this.db.select().from(table).where(this.scope(table, where));
  }

  /** INSERT; org_id is always set to this org, whatever the caller passed. */
  insert<T extends OrgTable>(table: T, values: Record<string, unknown> | Record<string, unknown>[]) {
    const rows = (Array.isArray(values) ? values : [values]).map((v) => ({ ...v, orgId: this.orgId }));
    return this.db.insert(table as MySqlTable).values(rows as never);
  }

  /** UPDATE ... WHERE org_id = this org AND where. org_id itself can never be changed. */
  update<T extends OrgTable>(table: T, set: Record<string, unknown>, where: SQL) {
    const { orgId: _ignored, ...rest } = set;
    return this.db.update(table as MySqlTable).set(rest as never).where(this.scope(table, where));
  }

  /** DELETE ... WHERE org_id = this org AND where. A where clause is required. */
  delete<T extends OrgTable>(table: T, where: SQL) {
    return this.db.delete(table as MySqlTable).where(this.scope(table, where));
  }
}
