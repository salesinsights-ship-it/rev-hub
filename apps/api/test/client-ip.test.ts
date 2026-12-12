import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { CLIENT_IP_HEADER, clientIp, stampClientIp } from '../src/client-ip';

const req = (headers: Record<string, string>, remote = '10.0.0.9') => ({ headers: { ...headers }, socket: { remoteAddress: remote } }) as unknown as IncomingMessage;

describe('client address for the sign-in rate limit (audit 2026-12-12)', () => {
  it('takes the first x-forwarded-for entry, as Better Auth 1.3 did, even when there are several', () => {
    expect(clientIp(req({ 'x-forwarded-for': '203.0.113.7, 10.1.1.1, 10.2.2.2' }))).toBe('203.0.113.7');
  });
  it('then x-real-ip, then the connection', () => {
    expect(clientIp(req({ 'x-real-ip': '198.51.100.4' }))).toBe('198.51.100.4');
    expect(clientIp(req({}, '::ffff:192.0.2.5'))).toBe('192.0.2.5');
    expect(clientIp(req({ 'x-forwarded-for': 'not-an-ip' }, '192.0.2.6'))).toBe('192.0.2.6');
  });
  it('handles IPv6', () => {
    expect(clientIp(req({ 'x-forwarded-for': '2001:db8::1' }))).toBe('2001:db8::1');
  });
  it('always overwrites the header Better Auth reads, so a caller cannot choose their own bucket', () => {
    const r = req({ [CLIENT_IP_HEADER]: '1.2.3.4', 'x-forwarded-for': '203.0.113.7' });
    let called = false;
    stampClientIp(r, null, () => { called = true; });
    expect(called).toBe(true);
    expect(r.headers[CLIENT_IP_HEADER]).toBe('203.0.113.7');
  });
  it('different people get different buckets; there is never an empty or shared fallback', () => {
    const a = clientIp(req({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }));
    const b = clientIp(req({ 'x-forwarded-for': '203.0.113.8, 10.0.0.1' }));
    expect(a).not.toBe(b);
    expect(clientIp(req({}, ''))).toBe('0.0.0.0');
  });
});
