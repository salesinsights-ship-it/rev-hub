// Storage for Better Auth's sign-in rate limit, in the database instead of each server copy's memory (audit
// finding). On Vercel several copies of the API run at once and new ones start often, so counts kept in memory
// were neither shared nor kept. This table is outside the per-organisation data: no one is signed in yet.
import { eq, sql } from 'drizzle-orm';
import type { Db } from './client';
import { authRateLimits } from './schema';

export interface RateLimitRow { key: string; count: number; lastRequest: number }

export function rateLimitStore(db: Db) {
  const store = {
    /**
     * Better Auth 1.7+: records one request and says whether it is allowed, in a single statement, so requests
     * arriving at the same moment on different copies of the API cannot all slip past the limit. Same rules as
     * Better Auth's own storage: the count starts again once a whole window has passed since the last request.
     */
    async consume(key: string, rule: { window: number; max: number }): Promise<{ allowed: boolean; retryAfter: number | null }> {
      const now = Date.now();
      const windowMs = rule.window * 1000;
      const t = authRateLimits;
      const counted = await db.insert(t).values({ key, count: 1, lastRequest: now })
        .onConflictDoUpdate({
          target: t.key,
          set: {
            count: sql`CASE WHEN ${t.lastRequest} <= ${now - windowMs} THEN 1 ELSE ${t.count} + 1 END`,
            lastRequest: now,
          },
          setWhere: sql`${t.lastRequest} <= ${now - windowMs} OR ${t.count} < ${rule.max}`,
        })
        .returning({ count: t.count });
      if (counted.length) {
        if (Math.random() < 0.01) await store.prune().catch(() => {});
        return { allowed: true, retryAfter: null };
      }
      const [r] = await db.select({ lastRequest: t.lastRequest }).from(t).where(eq(t.key, key)).limit(1);
      const last = r ? Number(r.lastRequest) : now;
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((last + windowMs - now) / 1000)) };
    },
    async get(key: string): Promise<RateLimitRow | undefined> {
      const [r] = await db.select().from(authRateLimits).where(eq(authRateLimits.key, key)).limit(1);
      return r ? { key: r.key, count: r.count, lastRequest: Number(r.lastRequest) } : undefined;
    },
    async set(key: string, value: RateLimitRow): Promise<void> {
      await db.insert(authRateLimits).values({ key, count: value.count, lastRequest: value.lastRequest })
        .onConflictDoUpdate({ target: authRateLimits.key, set: { count: value.count, lastRequest: value.lastRequest } });
      // Now and then, clear out old counters (about one write in a hundred).
      if (Math.random() < 0.01) await store.prune().catch(() => {});
    },
    /** Removes counters idle for over a day, so the table stays small. */
    async prune(now = Date.now()): Promise<void> {
      await db.delete(authRateLimits).where(sql`${authRateLimits.lastRequest} < ${now - 86_400_000}`);
    },
  };
  return store;
}
