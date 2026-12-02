// Removes secrets before anything is shown or logged. Two layers: headers that normally carry credentials are
// masked by name, and every known secret value is replaced wherever it appears (headers, URL, body).

const SECRET_HEADERS = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token|x-signature|x-hub-signature(-256)?|x-crm-signature)$/i;
const SECRET_PARAMS = /^(api[_-]?key|key|token|access[_-]?token|secret|password|signature|sig|auth)$/i;
export const MASK = '••••••';

export function maskHeaders(headers: Record<string, string>, secrets: string[] = []): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, SECRET_HEADERS.test(k) ? maskValue(v) : scrub(v, secrets)]));
}

/** "Bearer ••••••" keeps the scheme word so people can see which kind of credential was sent. */
function maskValue(v: string) {
  const m = /^(Bearer|Basic|Token|Digest)\s+/i.exec(v);
  return m ? `${m[1]} ${MASK}` : MASK;
}

export function maskUrl(raw: string, secrets: string[] = []): string {
  try {
    const u = new URL(raw);
    for (const k of [...u.searchParams.keys()]) if (SECRET_PARAMS.test(k)) u.searchParams.set(k, MASK);
    if (u.password) u.password = MASK;
    return scrub(u.toString(), secrets);
  } catch {
    return scrub(raw, secrets);
  }
}

/** Replaces every known secret (and its base64 form, as used by Basic auth) in a text. */
export function scrub(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 4) continue;
    out = out.split(s).join(MASK);
    const b64 = Buffer.from(s).toString('base64');
    if (b64.length >= 8) out = out.split(b64).join(MASK);
  }
  return out;
}

/** Deep copy of any JSON value with secrets replaced in every string. */
export function scrubJson<T>(value: T, secrets: string[] = []): T {
  if (typeof value === 'string') return scrub(value, secrets) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => scrubJson(v, secrets)) as unknown as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_PARAMS.test(k) && typeof v === 'string' && v ? MASK : scrubJson(v, secrets)])) as T;
  return value;
}

/** Bodies kept in the execution history are capped so one large answer cannot fill the database. */
export function clip(text: string, max = 64_000): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${(text.length - max).toLocaleString('en-IN')} more characters not kept)` : text;
}
