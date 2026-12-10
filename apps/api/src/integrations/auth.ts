// How the CRM proves who it is to an outside system. Shared by outgoing webhooks and API connections.
// Secret values (tokens, passwords, client secrets) come from the sealed secrets, never from the config.
import { invalid } from '@crm/db';
import type { SafeHttp } from './safe-http';

export type AuthType = 'none' | 'bearer' | 'api_key' | 'basic' | 'oauth2' | 'custom';
export interface AuthConfig {
  type: AuthType;
  apiKeyName?: string;          // api_key: header or query parameter name, e.g. X-API-Key
  apiKeyIn?: 'header' | 'query';
  username?: string;            // basic
  tokenUrl?: string;            // oauth2 (client credentials, or a refresh token you paste)
  clientId?: string;
  scope?: string;
  customHeaders?: string[];     // custom: header names; their values are secrets ("custom:<name>")
}
export const AUTH_SECRET_KEYS: Record<AuthType, string[]> = {
  none: [], bearer: ['token'], api_key: ['apiKey'], basic: ['password'], oauth2: ['clientSecret', 'refreshToken'], custom: [],
};

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;

export function validateAuth(a: unknown): AuthConfig {
  const x = (a ?? { type: 'none' }) as AuthConfig;
  if (!['none', 'bearer', 'api_key', 'basic', 'oauth2', 'custom'].includes(x.type)) throw invalid('Choose how to sign in to the other system');
  const out: AuthConfig = { type: x.type };
  if (x.type === 'api_key') {
    out.apiKeyIn = x.apiKeyIn === 'query' ? 'query' : 'header';
    out.apiKeyName = String(x.apiKeyName ?? '').trim();
    if (!out.apiKeyName || (out.apiKeyIn === 'header' && !HEADER_NAME.test(out.apiKeyName))) throw invalid('Give the API key a valid header or parameter name, for example X-API-Key');
  }
  if (x.type === 'basic') {
    out.username = String(x.username ?? '');
    if (!out.username) throw invalid('Enter the user name for basic authentication');
  }
  if (x.type === 'oauth2') {
    out.tokenUrl = String(x.tokenUrl ?? '').trim();
    out.clientId = String(x.clientId ?? '').trim();
    out.scope = x.scope ? String(x.scope).trim() : undefined;
    if (!out.tokenUrl) throw invalid('Enter the token address for OAuth 2.0');
    if (!out.clientId) throw invalid('Enter the client ID for OAuth 2.0');
  }
  if (x.type === 'custom') {
    const names = [...new Set((Array.isArray(x.customHeaders) ? x.customHeaders : []).map((n) => String(n ?? '').trim()).filter(Boolean))];
    if (names.length === 0) throw invalid('Add at least one authentication header, for example X-Client-Token');
    if (names.length > 10) throw invalid('Add up to 10 authentication headers');
    for (const n of names) if (!HEADER_NAME.test(n) || ['host', 'content-length', 'transfer-encoding', 'connection'].includes(n.toLowerCase())) throw invalid(`"${n}" is not a valid header name`);
    out.customHeaders = names;
  }
  return out;
}

export function validHeaderName(name: string) { return HEADER_NAME.test(name); }

// Access tokens from OAuth are kept in memory only, until shortly before they expire.
const tokenCache = new Map<string, { token: string; until: number }>();

async function oauthToken(cacheKey: string, a: AuthConfig, secrets: Record<string, string>, http: SafeHttp): Promise<string> {
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.until > Date.now()) return hit.token;
  const form = new URLSearchParams();
  if (secrets.refreshToken) { form.set('grant_type', 'refresh_token'); form.set('refresh_token', secrets.refreshToken); }
  else form.set('grant_type', 'client_credentials');
  form.set('client_id', a.clientId ?? '');
  if (secrets.clientSecret) form.set('client_secret', secrets.clientSecret);
  if (a.scope) form.set('scope', a.scope);
  const r = await http.send({ method: 'POST', url: a.tokenUrl!, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString(), timeoutMs: 10_000 });
  let data: { access_token?: string; expires_in?: number; error?: string; error_description?: string } = {};
  try { data = JSON.parse(r.body); } catch { /* not JSON */ }
  if (r.status < 200 || r.status >= 300 || !data.access_token) {
    throw new Error(`The OAuth token request failed (${r.status}${data.error ? `: ${data.error}${data.error_description ? ` - ${data.error_description}` : ''}` : ''})`);
  }
  const life = Math.max(Number(data.expires_in) || 3600, 120);
  tokenCache.set(cacheKey, { token: data.access_token, until: Date.now() + (life - 60) * 1000 });
  return data.access_token;
}

export function forgetToken(cacheKey: string) { tokenCache.delete(cacheKey); }

/** Adds credentials to a request. Returns the secret values used, so they can be masked in logs. */
export async function applyAuth(a: AuthConfig, secrets: Record<string, string>, req: { url: URL; headers: Record<string, string> }, http: SafeHttp, cacheKey: string): Promise<string[]> {
  switch (a.type) {
    case 'bearer':
      if (!secrets.token) throw new Error('The bearer token is missing; enter it again in the integration settings');
      req.headers.authorization = `Bearer ${secrets.token}`;
      return [secrets.token];
    case 'api_key':
      if (!secrets.apiKey) throw new Error('The API key is missing; enter it again in the integration settings');
      if (a.apiKeyIn === 'query') req.url.searchParams.set(a.apiKeyName!, secrets.apiKey);
      else req.headers[a.apiKeyName!.toLowerCase()] = secrets.apiKey;
      return [secrets.apiKey];
    case 'basic': {
      const pair = `${a.username}:${secrets.password ?? ''}`;
      req.headers.authorization = `Basic ${Buffer.from(pair).toString('base64')}`;
      return [secrets.password ?? '', pair].filter(Boolean);
    }
    case 'oauth2': {
      const token = await oauthToken(cacheKey, a, secrets, http);
      req.headers.authorization = `Bearer ${token}`;
      return [token, secrets.clientSecret, secrets.refreshToken].filter(Boolean) as string[];
    }
    case 'custom': {
      const used: string[] = [];
      for (const name of a.customHeaders ?? []) {
        const v = secrets[`custom:${name}`];
        if (!v) throw new Error(`The value of the ${name} header is missing; enter it again in the connection settings`);
        req.headers[name.toLowerCase()] = v;
        used.push(v);
      }
      return used;
    }
    default:
      return [];
  }
}
