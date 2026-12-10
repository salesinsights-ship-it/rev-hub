// Integration secrets (tokens, passwords, signing keys) are sealed with AES-256-GCM before they reach the
// database. The key comes from INTEGRATIONS_ENCRYPTION_KEY and never leaves the server. Sealed text looks like
// "v1.<key id>.<iv>.<tag>.<data>" so the key can be rotated: new secrets use the current key, and old ones still
// open with INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS until they are saved again.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type Secrets = Record<string, string>;

interface Key { id: string; bytes: Buffer }

function toKey(raw: string): Key {
  if (raw.length < 32) throw new Error('INTEGRATIONS_ENCRYPTION_KEY must be at least 32 characters');
  // Any long random text works; it is stretched to exactly 32 bytes.
  const bytes = createHash('sha256').update(raw, 'utf8').digest();
  return { id: createHash('sha256').update(bytes).digest('hex').slice(0, 8), bytes };
}

export class SecretBox {
  private readonly current: Key;
  private readonly all: Map<string, Key>;

  constructor(currentKey: string, previousKeys: string[] = []) {
    this.current = toKey(currentKey);
    this.all = new Map([this.current, ...previousKeys.filter(Boolean).map(toKey)].map((k) => [k.id, k]));
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): SecretBox | null {
    const k = env.INTEGRATIONS_ENCRYPTION_KEY;
    if (!k) return null;
    try {
      return new SecretBox(k, (env.INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS ?? '').split(',').map((s) => s.trim()));
    } catch (e) {
      // A bad key must not stop the CRM from starting; integrations that need secrets say the key is missing.
      console.error(`Integration secrets are switched off: ${(e as Error).message}`);
      return null;
    }
  }

  seal(secrets: Secrets): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.current.bytes, iv);
    const data = Buffer.concat([c.update(JSON.stringify(secrets), 'utf8'), c.final()]);
    return ['v1', this.current.id, iv.toString('base64url'), c.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }

  open(sealed: string | null | undefined): Secrets {
    if (!sealed) return {};
    const [v, id, iv, tag, data] = sealed.split('.');
    if (v !== 'v1') throw new Error('Unknown secret format');
    const key = this.all.get(id);
    if (!key) throw new Error('This secret was saved with an encryption key the server no longer has');
    const d = createDecipheriv('aes-256-gcm', key.bytes, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8'));
  }

  /** True when the sealed text uses an older key and should be saved again. */
  isStale(sealed: string | null | undefined) {
    return !!sealed && sealed.split('.')[1] !== this.current.id;
  }
}

/** "••••1a2b" for showing that a secret is set without showing it. */
export function hint(secret: string): string {
  return secret.length <= 8 ? '••••' : `••••${secret.slice(-4)}`;
}
export const hints = (s: Secrets) => Object.fromEntries(Object.entries(s).filter(([, v]) => v).map(([k, v]) => [k, hint(v)]));

/** Constant-time comparison for tokens and signatures. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A new random secret (for incoming webhook tokens and signing keys). */
export const newSecret = (bytes = 32) => randomBytes(bytes).toString('base64url');
