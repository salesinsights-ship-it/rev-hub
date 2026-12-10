export const DB = Symbol('DB');
export const DB_POOL = Symbol('DB_POOL');
export const SESSIONS = Symbol('SESSIONS');
export const HASHER = Symbol('HASHER');

/** Who is calling. Set by SessionGuard; every handler gets its data through `tenant` only. */
/** sessionToken identifies the browser session, so a password change can keep this one and sign out the others. */
export interface RequestContext { userId: string; orgId: string; sessionToken?: string }

/** Reads the signed-in session from request headers (Better Auth in the app, a fake in tests). */
export interface SessionReader {
  read(headers: Record<string, string | string[] | undefined>): Promise<RequestContext | null>;
}
