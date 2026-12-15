import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

/**
 * The one header Better Auth reads the client address from (auth.ts → advanced.ipAddress). The API always overwrites
 * it before Better Auth sees the request, so a caller cannot set it.
 */
export const CLIENT_IP_HEADER = 'x-crm-client-ip';

const clean = (v: string | undefined): string | null => {
  if (!v) return null;
  const ip = v.trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  return isIP(ip) ? ip : null;
};
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * The address of the person making the request, as one value, used for the sign-in rate limit and the login log.
 * Same choice as Better Auth 1.3 made (the first x-forwarded-for entry), then x-real-ip, then the connection itself.
 * Better Auth 1.7 refuses an x-forwarded-for with several entries and would put every user in one shared bucket
 * (3 sign-ins per 10 seconds for the whole company): audit 2026-12-12.
 */
export function clientIp(req: IncomingMessage): string {
  const forwarded = first(req.headers['x-forwarded-for'])?.split(',').map((s) => clean(s)).find(Boolean);
  return forwarded ?? clean(first(req.headers['x-real-ip'])) ?? clean(req.socket?.remoteAddress) ?? '0.0.0.0';
}

/** Express middleware: stamps CLIENT_IP_HEADER on every request, replacing anything the caller sent. */
export function stampClientIp(req: IncomingMessage, _res: unknown, next: () => void) {
  req.headers[CLIENT_IP_HEADER] = clientIp(req);
  next();
}
