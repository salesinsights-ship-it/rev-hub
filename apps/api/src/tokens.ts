export const DB = Symbol('DB');
export const SESSIONS = Symbol('SESSIONS');

/** Who is calling. Set by SessionGuard; every handler gets its data through `tenant` only. */
export interface RequestContext { userId: string; orgId: string }

/** Reads the signed-in session from request headers (Better Auth in the app, a fake in tests). */
export interface SessionReader {
  read(headers: Record<string, string | string[] | undefined>): Promise<RequestContext | null>;
}
