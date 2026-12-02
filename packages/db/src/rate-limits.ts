// Storage for Better Auth's sign-in rate limit, in the database instead of each server copy's memory (audit
// finding). On Vercel several copies of the API run at once and new ones start often, so counts kept in memory
// were neither shared nor kept. This table is outside the per-organisation data: no one is signed in yet.
import { eq, sql } from 'drizzle-orm';
import type { Db } from './client';
import { authRateLimits } from './schema';

export interface RateLimitRow { key: string; count: number; lastRequest: number }

export function rateLimitStore(db: Db) {
  const store = {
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
