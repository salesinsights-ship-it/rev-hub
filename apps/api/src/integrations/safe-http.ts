// The only way the CRM calls a user-supplied address. It protects our own network (SSRF):
// - https only (plain http only when the integration explicitly allows it, and never to a private address)
// - the host name is looked up here and every address is checked: no localhost, private, link-local,
//   carrier-grade NAT, multicast, reserved, or cloud metadata addresses (IPv4 and IPv6, including IPv4 hidden
//   inside IPv6 such as ::ffff:127.0.0.1 or 64:ff9b::a9fe:a9fe)
// - the connection goes to the exact address that was checked, so a second DNS answer cannot switch it
// - redirects are followed by hand (at most 3) and every new address is checked again
// - time, request size and response size are capped
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { lookup as dnsLookup } from 'node:dns';

export const LIMITS = { timeoutMs: 10_000, maxTimeoutMs: 30_000, maxRequestBytes: 1_000_000, maxResponseBytes: 1_000_000, maxRedirects: 3 };

export class BlockedDestination extends Error {
  readonly blocked = true;
}

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as [string, number][]) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128], ['::1', 128], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as [string, number][]) blocked.addSubnet(net, bits, 'ipv6');

/** IPv4 address hidden in an IPv6 one (mapped ::ffff:a.b.c.d, compatible ::a.b.c.d, NAT64 64:ff9b::/96, 6to4 2002::/16). */
function embeddedV4(ip: string): string | null {
  const full = expandV6(ip);
  if (!full) return null;
  const g = full.split(':').map((h) => parseInt(h, 16));
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return v4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4(g[6], g[7]);
  if (g[0] === 0x2002) return v4(g[1], g[2]);
  return null;
}

function expandV6(ip: string): string | null {
  let s = ip.split('%')[0];
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const p = dotted[1].split('.').map(Number);
    s = s.slice(0, -dotted[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const fill = s.includes('::') ? 8 - h.length - t.length : 0;
  const parts = [...h, ...Array(fill).fill('0'), ...t];
  return parts.length === 8 ? parts.map((x) => x.padStart(4, '0')).join(':') : null;
}

/** True when an address must never be called. */
export function isBlockedAddress(ip: string): boolean {
  const fam = isIP(ip);
  if (fam === 4) return blocked.check(ip, 'ipv4');
  if (fam === 6) {
    const v4 = embeddedV4(ip);
    if (v4 && blocked.check(v4, 'ipv4')) return true;
    if (blocked.check(ip, 'ipv6')) return true;
    // Only global unicast (2000::/3) is reachable on the internet.
    const first = parseInt(expandV6(ip)?.slice(0, 4) ?? '0', 16);
    return !(first >= 0x2000 && first <= 0x3fff) && !v4;
  }
  return true;
}

const BLOCKED_NAMES = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$|^metadata(\.google\.internal)?$/i;

export interface UrlRules { allowHttp?: boolean; allowPrivate?: boolean /* tests only; never set from user input */ }

/** Checks an address before anything is sent. Throws BlockedDestination with a plain reason. */
export function checkUrl(raw: string, rules: UrlRules = {}): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new BlockedDestination('That is not a valid web address'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && rules.allowHttp)) {
    throw new BlockedDestination(u.protocol === 'http:' ? 'Use an https:// address (plain http is not secure)' : `Addresses starting ${u.protocol} are not allowed`);
  }
  if (u.username || u.password) throw new BlockedDestination('Put credentials in the authentication settings, not in the address');
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (![80, 443].includes(port) && port < 1024) throw new BlockedDestination(`Port ${port} is not allowed`);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!rules.allowPrivate) {
    if (BLOCKED_NAMES.test(host)) throw new BlockedDestination('Internal addresses are not allowed');
    if (isIP(host) && isBlockedAddress(host)) throw new BlockedDestination('Private and internal addresses are not allowed');
  }
  return u;
}

/** DNS lookup that refuses blocked addresses; Node then connects to the address this returns. */
function guardedLookup(allowPrivate: boolean, resolver: typeof dnsLookup = dnsLookup, treatAsPublic: string[] = []): LookupFunction {
  return (hostname, options, callback) => {
    resolver(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = (addresses as unknown as { address: string; family: number }[]) ?? [];
      const bad = list.find((a) => isBlockedAddress(a.address) && !treatAsPublic.includes(a.address));
      if (!allowPrivate && (list.length === 0 || bad)) {
        return callback(new BlockedDestination(`${hostname} points to a private or internal address, which is not allowed`), '', 0);
      }
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
      callback(null, list[0].address, list[0].family);
    });
  };
}

export interface SafeRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  followRedirects?: boolean;
}

export interface SafeResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  durationMs: number;
  finalUrl: string;
  redirects: number;
}

export interface SafeHttpOptions extends UrlRules {
  resolver?: typeof dnsLookup;
  userAgent?: string;
  /** Tests only: addresses (such as 127.0.0.1 for a local test server) to treat as public. Never set in the app. */
  treatAsPublic?: string[];
}

export class SafeHttp {
  constructor(private readonly opts: SafeHttpOptions = {}) {}

  /** The address rules this sender applies (used to check addresses when they are saved). */
  get rules(): UrlRules { return { allowHttp: this.opts.allowHttp, allowPrivate: this.opts.allowPrivate }; }

  async send(req: SafeRequest, rules: UrlRules = {}): Promise<SafeResponse> {
    const r = { allowHttp: rules.allowHttp ?? this.opts.allowHttp, allowPrivate: this.opts.allowPrivate };
    const started = Date.now();
    const timeout = Math.min(Math.max(req.timeoutMs ?? LIMITS.timeoutMs, 1000), LIMITS.maxTimeoutMs);
    const body = req.body === undefined ? undefined : Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body, 'utf8');
    if (body && body.length > LIMITS.maxRequestBytes) throw new Error(`The request body is larger than ${LIMITS.maxRequestBytes / 1_000_000} MB`);
    let url = checkUrl(req.url, r);
    let method = req.method.toUpperCase();
    let sendBody = body;
    let redirects = 0;
    for (;;) {
      const left = timeout - (Date.now() - started);
      if (left <= 0) throw new Error(`No answer within ${timeout / 1000} seconds`);
      const res = await this.once(url, method, req.headers ?? {}, sendBody, left);
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location && req.followRedirects !== false) {
        if (++redirects > LIMITS.maxRedirects) throw new Error(`Too many redirects (more than ${LIMITS.maxRedirects})`);
        const next = new URL(res.headers.location, url);
        // A redirect may never downgrade to http unless http is allowed; the new address is checked again.
        url = checkUrl(next.toString(), r);
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) { method = 'GET'; sendBody = undefined; }
        continue;
      }
      return { ...res, durationMs: Date.now() - started, finalUrl: url.toString(), redirects };
    }
  }

  private once(url: URL, method: string, headers: Record<string, string>, body: Buffer | undefined, timeoutMs: number): Promise<Omit<SafeResponse, 'durationMs' | 'finalUrl' | 'redirects'>> {
    const lib = url.protocol === 'https:' ? https : http;
    const h: Record<string, string> = { 'user-agent': this.opts.userAgent ?? 'Suraasa-CRM-Integrations/1.0', accept: '*/*', ...lowerKeys(headers) };
    for (const k of ['host', 'connection', 'transfer-encoding', 'content-length', 'keep-alive', 'upgrade', 'proxy-authorization', 'te', 'trailer']) delete h[k];
    if (body) h['content-length'] = String(body.length);
    return new Promise((resolve, reject) => {
      const rq = lib.request(url, {
        method, headers: h, timeout: timeoutMs, agent: false,
        lookup: guardedLookup(!!this.opts.allowPrivate, this.opts.resolver, this.opts.treatAsPublic),
      }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on('data', (c: Buffer) => {
          if (truncated) return;
          size += c.length;
          if (size > LIMITS.maxResponseBytes) { truncated = true; chunks.push(c.subarray(0, c.length - (size - LIMITS.maxResponseBytes))); res.destroy(); return; }
          chunks.push(c);
        });
        const done = () => resolve({ status: res.statusCode ?? 0, headers: flatHeaders(res.headers), body: Buffer.concat(chunks).toString('utf8'), truncated });
        res.on('end', done);
        res.on('close', () => { if (truncated) done(); });
        res.on('error', (e) => (truncated ? done() : reject(e)));
      });
      rq.on('timeout', () => rq.destroy(new Error(`No answer within ${Math.round(timeoutMs / 1000)} seconds`)));
      rq.on('error', (e) => reject(e));
      if (body) rq.write(body);
      rq.end();
    });
  }
}

const lowerKeys = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k.toLowerCase().trim(), String(v)]));
function flatHeaders(h: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (v !== undefined) out[k] = Array.isArray(v) ? v.join(', ') : v;
  return out;
}

/** Plain-English troubleshooting hints for common failures. */
export function explainFailure(e: unknown): string {
  const err = e as NodeJS.ErrnoException & { blocked?: boolean };
  if (err?.blocked) return err.message;
  switch (err?.code) {
    case 'ENOTFOUND': return 'The address could not be found. Check the spelling of the domain.';
    case 'ECONNREFUSED': return 'The server refused the connection. Check the address and port.';
    case 'ECONNRESET': return 'The server closed the connection unexpectedly.';
    case 'CERT_HAS_EXPIRED': return 'The server\'s security certificate has expired.';
    case 'DEPTH_ZERO_SELF_SIGNED_CERT': case 'SELF_SIGNED_CERT_IN_CHAIN': return 'The server uses a self-signed certificate, which is not trusted.';
    case 'ERR_TLS_CERT_ALTNAME_INVALID': return 'The server\'s certificate does not match its address.';
  }
  return err?.message || 'The request failed';
}
