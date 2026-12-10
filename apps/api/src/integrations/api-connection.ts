// Feature 3: Connect a custom API endpoint. One connection holds where the other system lives (base address,
// version), how the CRM signs in to it, default headers, a time limit and retries. Under it the user saves any
// number of requests (method, path, path and query parameters, headers, body) and tests each one for real.
// A request can describe how to read its answer (list path, fields, pagination); saved requests are the reusable
// API actions and search functions that later steps and the automation builder use.
import { randomBytes } from 'node:crypto';
import { detectFields, formFields, getPath, invalid, render, renderText } from '@crm/db';
import { AUTH_SECRET_KEYS, applyAuth, forgetToken, validHeaderName, validateAuth, type AuthConfig } from './auth';
import { checkUrl, explainFailure, type SafeHttp, type SafeResponse, type UrlRules } from './safe-http';
import { clip, maskHeaders, maskUrl, scrub, scrubJson } from './sanitize';
import type { HeaderConfig } from './webhook-out';

export const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type ApiMethod = (typeof API_METHODS)[number];
export type BodyType = 'none' | 'json' | 'form' | 'text';
export type ResponseFormat = 'auto' | 'json' | 'text';
export type PaginationType = 'none' | 'page' | 'offset' | 'cursor' | 'link';

export interface NameValue { name: string; value: string }
export interface InputDef { name: string; label?: string; required?: boolean; example?: string }
export interface FieldPick { name: string; path: string }
export interface Pagination {
  type: PaginationType;
  param?: string;        // page: page number parameter; offset: offset parameter; cursor: cursor parameter
  sizeParam?: string;    // page/offset: page size parameter (optional)
  size?: number;         // page/offset: records per page
  start?: number;        // page: first page number (usually 1 or 0)
  cursorPath?: string;   // cursor: where the next cursor is in the answer
  nextPath?: string;     // link: where the next page address is in the answer (empty = the Link header)
  maxPages: number;
}

export interface ApiRequest {
  id: string;
  name: string;
  description?: string;
  use: 'action' | 'search';
  method: ApiMethod;
  path: string;                 // added to the base address; {name} is a path parameter, {{input.x}} a variable
  pathParams: NameValue[];
  query: NameValue[];
  headers: NameValue[];
  bodyType: BodyType;
  body: string;                 // JSON (with variables) for json and form, plain text for text
  timeoutSeconds: number | null; // null: the connection's time limit
  responseFormat: ResponseFormat;
  inputs: InputDef[];           // values the caller gives: {{input.email}}
  listPath: string;             // where the records are in the answer; empty = the whole answer
  result: 'single' | 'list';
  fields: FieldPick[];          // named values taken from each record (relative to it)
  pagination: Pagination;
  lastTest?: { ok: boolean; status: number | null; at: string } | null;
}

export interface ApiConnectionConfig {
  baseUrl: string;
  version: { value: string; in: 'none' | 'path' | 'header' | 'query'; name: string };
  auth: AuthConfig;
  headers: HeaderConfig[];      // sent with every request; secret ones are stored sealed
  timeoutSeconds: number;
  retry: { attempts: number; delaySeconds: number };
  requests: ApiRequest[];
}

export const API_CALL = 'api.request';
const MAX_REQUESTS = 50;
const MAX_ROWS = 30;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,59}$/;
const PARAM = /^[A-Za-z0-9_.[\]-]{1,100}$/;
/** {name} in a path, but not {{variables}}. */
const PATH_PARAM = /(?<!\{)\{([A-Za-z_][A-Za-z0-9_-]*)\}(?!\})/g;

const text = (v: unknown, max = 2000) => String(v ?? '').slice(0, max);
const rows = (v: unknown, what: string): NameValue[] => {
  const list = (Array.isArray(v) ? v : []).map((r) => ({ name: text((r as NameValue)?.name, 100).trim(), value: text((r as NameValue)?.value) }));
  if (list.length > MAX_ROWS) throw invalid(`Add up to ${MAX_ROWS} ${what}`);
  return list.filter((r) => r.name || r.value);
};

export const newRequestId = () => randomBytes(6).toString('base64url');

/** "$.data.items[0].id" (JSONPath) and "data.items.0.id" both work; the second form is stored. */
export function normalisePath(p: unknown): string {
  let s = String(p ?? '').trim();
  if (s === '$' || s === '') return '';
  s = s.replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1').replace(/\[['"]([^'"]+)['"]\]/g, '.$1').replace(/^\./, '');
  if (s.length > 300) throw invalid('A field path can be at most 300 characters');
  return s;
}

function validatePagination(p: Partial<Pagination> | undefined): Pagination {
  const type = (p?.type ?? 'none') as PaginationType;
  if (!['none', 'page', 'offset', 'cursor', 'link'].includes(type)) throw invalid('Unknown kind of pagination');
  const maxPages = Math.round(Number(p?.maxPages ?? 5));
  if (!(maxPages >= 1 && maxPages <= 10)) throw invalid('Fetch between 1 and 10 pages');
  const out: Pagination = { type, maxPages };
  if (type === 'none') return out;
  const name = (v: unknown, label: string) => {
    const s = text(v, 100).trim();
    if (!PARAM.test(s)) throw invalid(`Enter the ${label}`);
    return s;
  };
  if (type === 'page' || type === 'offset') {
    out.param = name(p?.param, type === 'page' ? 'page number parameter, for example page' : 'offset parameter, for example offset');
    out.sizeParam = p?.sizeParam ? name(p.sizeParam, 'page size parameter') : undefined;
    out.size = Math.round(Number(p?.size ?? 50));
    if (!(out.size >= 1 && out.size <= 1000)) throw invalid('The page size must be between 1 and 1000');
    if (type === 'page') out.start = Number(p?.start ?? 1) === 0 ? 0 : 1;
  }
  if (type === 'cursor') {
    out.param = name(p?.param, 'cursor parameter, for example cursor');
    out.cursorPath = normalisePath(p?.cursorPath);
    if (!out.cursorPath) throw invalid('Say where the next cursor is in the answer, for example meta.next_cursor');
  }
  if (type === 'link') out.nextPath = normalisePath(p?.nextPath);
  return out;
}

export function validateRequest(r: Partial<ApiRequest>): ApiRequest {
  const name = text(r?.name, 200).trim();
  if (!name) throw invalid('Give each request a name');
  const method = String(r?.method ?? 'GET').toUpperCase() as ApiMethod;
  if (!API_METHODS.includes(method)) throw invalid('Choose GET, POST, PUT, PATCH or DELETE');
  const path = text(r?.path, 2000).trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) throw invalid('The endpoint path is added to the base address; enter only the part after it, for example /contacts');
  const pathParams = rows(r?.pathParams, 'path parameters');
  for (const p of pathParams) if (!NAME.test(p.name)) throw invalid(`"${p.name}" is not a valid path parameter name`);
  for (const m of path.matchAll(PATH_PARAM)) if (!pathParams.some((p) => p.name === m[1])) throw invalid(`The path uses {${m[1]}}; add a path parameter with that name`);
  const query = rows(r?.query, 'query parameters');
  for (const q of query) if (!q.name) throw invalid('Give every query parameter a name');
  const headers = rows(r?.headers, 'headers');
  for (const h of headers) {
    if (!validHeaderName(h.name)) throw invalid(`"${h.name}" is not a valid header name`);
    if (['host', 'content-length', 'transfer-encoding', 'connection'].includes(h.name.toLowerCase())) throw invalid(`The ${h.name} header is set automatically`);
  }
  const bodyType = (r?.bodyType ?? (method === 'GET' || method === 'DELETE' ? 'none' : 'json')) as BodyType;
  if (!['none', 'json', 'form', 'text'].includes(bodyType)) throw invalid('Choose the body type: none, JSON, form or text');
  const body = bodyType === 'none' ? '' : text(r?.body, 50_000);
  if ((bodyType === 'json' || bodyType === 'form') && body.trim()) {
    try { JSON.parse(body); } catch { throw invalid(bodyType === 'json' ? 'The request body is not valid JSON' : 'Write form fields as a JSON object, for example {"email": "{{input.email}}"}'); }
  }
  const timeoutSeconds = r?.timeoutSeconds === null || r?.timeoutSeconds === undefined || (r.timeoutSeconds as unknown) === '' ? null : Math.round(Number(r.timeoutSeconds));
  if (timeoutSeconds !== null && !(timeoutSeconds >= 1 && timeoutSeconds <= 30)) throw invalid('The time limit must be between 1 and 30 seconds');
  const responseFormat = (r?.responseFormat ?? 'auto') as ResponseFormat;
  if (!['auto', 'json', 'text'].includes(responseFormat)) throw invalid('Choose the expected answer: JSON, text or detect');
  const inputs = (Array.isArray(r?.inputs) ? r.inputs : []).map((i) => ({ name: text(i?.name, 60).trim(), label: text(i?.label, 200).trim() || undefined, required: !!i?.required, example: text(i?.example, 500) || undefined }));
  if (inputs.length > 20) throw invalid('Add up to 20 inputs');
  const seen = new Set<string>();
  for (const i of inputs) {
    if (!NAME.test(i.name)) throw invalid(`"${i.name}" is not a valid input name (letters, numbers and _, starting with a letter)`);
    if (seen.has(i.name)) throw invalid(`The input "${i.name}" is listed twice`);
    seen.add(i.name);
  }
  const fields = (Array.isArray(r?.fields) ? r.fields : []).map((f) => ({ name: text(f?.name, 60).trim(), path: normalisePath(f?.path) }));
  if (fields.length > 50) throw invalid('Pick up to 50 fields');
  const names = new Set<string>();
  for (const f of fields) {
    if (!NAME.test(f.name)) throw invalid(`"${f.name}" is not a valid field name (letters, numbers and _, starting with a letter)`);
    if (names.has(f.name)) throw invalid(`The field name "${f.name}" is used twice`);
    names.add(f.name);
  }
  const use = r?.use === 'search' ? 'search' : 'action';
  const result = r?.result === 'list' ? 'list' : 'single';
  return {
    id: typeof r?.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(r.id) ? r.id : newRequestId(),
    name, description: text(r?.description, 1000).trim() || undefined, use, method, path, pathParams, query, headers, bodyType, body, timeoutSeconds,
    responseFormat, inputs, listPath: normalisePath(r?.listPath), result, fields, pagination: validatePagination(r?.pagination),
    lastTest: r?.lastTest ?? null,
  };
}

/** Checks a connection. `forActivation` also requires a working base address and at least one request. */
export function validateApiConnection(input: Partial<ApiConnectionConfig>, forActivation = false, rules: UrlRules = {}): ApiConnectionConfig {
  const c = input ?? {};
  const baseUrl = text(c.baseUrl, 2000).trim().replace(/\/+$/, '');
  if (baseUrl || forActivation) {
    let u: URL;
    try { u = checkUrl(baseUrl, rules); } catch (e) { throw invalid((e as Error).message); }
    if (u.search || u.hash) throw invalid('The base address cannot contain ? or #; add query parameters to each request');
  }
  const vIn = (c.version?.in ?? 'none') as ApiConnectionConfig['version']['in'];
  if (!['none', 'path', 'header', 'query'].includes(vIn)) throw invalid('Choose where the API version goes');
  const version = { value: text(c.version?.value, 100).trim(), in: vIn, name: text(c.version?.name, 100).trim() };
  if (version.in !== 'none' && !version.value) throw invalid('Enter the API version, or choose not to send one');
  if (version.in === 'path' && !/^[A-Za-z0-9._-]+$/.test(version.value)) throw invalid('A version in the path can use only letters, numbers, dots, dashes and _');
  if (version.in === 'header' && !validHeaderName(version.name)) throw invalid('Enter the header that carries the version, for example Api-Version');
  if (version.in === 'query' && !PARAM.test(version.name)) throw invalid('Enter the query parameter that carries the version, for example version');
  const headers = (Array.isArray(c.headers) ? c.headers : []).map((h) => ({ name: text(h?.name, 100).trim(), value: h?.secret ? undefined : text(h?.value), secret: !!h?.secret }));
  if (headers.length > MAX_ROWS) throw invalid(`Add up to ${MAX_ROWS} headers`);
  for (const h of headers) {
    if (!validHeaderName(h.name)) throw invalid(`"${h.name}" is not a valid header name`);
    if (['host', 'content-length', 'transfer-encoding', 'connection'].includes(h.name.toLowerCase())) throw invalid(`The ${h.name} header is set automatically`);
  }
  const timeoutSeconds = Math.round(Number(c.timeoutSeconds ?? 10));
  if (!(timeoutSeconds >= 1 && timeoutSeconds <= 30)) throw invalid('The time limit must be between 1 and 30 seconds');
  const attempts = Math.round(Number(c.retry?.attempts ?? 2));
  const delaySeconds = Math.round(Number(c.retry?.delaySeconds ?? 1));
  if (!(attempts >= 0 && attempts <= 3)) throw invalid('Retries must be between 0 and 3');
  if (!(delaySeconds >= 1 && delaySeconds <= 10)) throw invalid('The wait between retries must be between 1 and 10 seconds');
  const requests = (Array.isArray(c.requests) ? c.requests : []).map((r) => validateRequest(r));
  if (requests.length > MAX_REQUESTS) throw invalid(`Save up to ${MAX_REQUESTS} requests per connection`);
  const ids = new Set<string>();
  for (const r of requests) { if (ids.has(r.id)) r.id = newRequestId(); ids.add(r.id); }
  if (forActivation && requests.length === 0) throw invalid('Save at least one request before activating');
  return { baseUrl, version, auth: validateAuth(c.auth), headers, timeoutSeconds, retry: { attempts, delaySeconds }, requests };
}

export function apiSecretKeys(cfg: ApiConnectionConfig): string[] {
  return [...AUTH_SECRET_KEYS[cfg.auth.type], ...(cfg.auth.customHeaders ?? []).map((h) => `custom:${h}`), ...cfg.headers.filter((h) => h.secret).map((h) => `header:${h.name}`)];
}

// ---------------------------------------------------------------- running a request

export interface CallOptions { inputs?: Record<string, unknown>; context?: Record<string, unknown>; maxPages?: number }

export interface CallAttempt { status: number | null; error: string | null; durationMs: number }
export interface CallResult {
  ok: boolean;
  status: number | null;
  error: string | null;
  hint: string | null;
  durationMs: number;
  attempts: CallAttempt[];
  request: { method: string; url: string; headers: Record<string, string>; body: string | null } | null;
  response: { headers: Record<string, string>; body: string; truncated: boolean; format: 'json' | 'text' } | null;
  /** The parsed answer of the first page (JSON only), secrets removed. */
  data: unknown;
  fields: ReturnType<typeof detectFields>;
  /** Records read from every page, each reduced to the chosen fields when fields are set. */
  records: Record<string, unknown>[];
  /** The first record (for single-record requests), or null. */
  record: Record<string, unknown> | null;
  pages: number;
  morePages: boolean;
}

/** Inputs checked against the request's input list: required ones must be there. */
export function checkInputs(req: ApiRequest, given: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const i of req.inputs) {
    const v = given[i.name];
    const empty = v === undefined || v === null || String(v).trim() === '';
    if (empty && i.required) throw invalid(`Enter a value for ${i.label || i.name}`);
    if (!empty) out[i.name] = typeof v === 'string' ? v.slice(0, 2000) : v;
  }
  return out;
}

interface Built { method: string; url: URL; headers: Record<string, string>; body: string | undefined; shownBody: string | null }

function build(cfg: ApiConnectionConfig, req: ApiRequest, secrets: Record<string, string>, ctx: Record<string, unknown>): Built {
  let path = req.path.replace(PATH_PARAM, (_, name: string) => {
    const p = req.pathParams.find((x) => x.name === name);
    const v = p ? renderText(p.value, ctx) : '';
    if (!v) throw invalid(`The path parameter {${name}} is empty`);
    return encodeURIComponent(v);
  });
  // Variables written straight into the path are encoded too, so a value cannot add path segments or a query.
  path = path.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m) => encodeURIComponent(renderText(m, ctx)));
  const base = cfg.version.in === 'path' ? `${cfg.baseUrl}/${cfg.version.value}` : cfg.baseUrl;
  const url = new URL(base + (path ? (path.startsWith('/') || path.startsWith('?') ? path : `/${path}`) : ''));
  if (url.origin !== new URL(cfg.baseUrl).origin) throw invalid('The request would leave the base address');
  for (const q of req.query) url.searchParams.append(q.name, renderText(q.value, ctx));
  if (cfg.version.in === 'query') url.searchParams.set(cfg.version.name, cfg.version.value);
  const headers: Record<string, string> = { accept: req.responseFormat === 'text' ? 'text/plain, */*' : 'application/json, */*;q=0.5' };
  for (const h of cfg.headers) {
    const v = h.secret ? secrets[`header:${h.name}`] : h.value;
    if (v !== undefined && v !== '') headers[h.name.toLowerCase()] = renderText(String(v), ctx);
  }
  if (cfg.version.in === 'header') headers[cfg.version.name.toLowerCase()] = cfg.version.value;
  for (const h of req.headers) headers[h.name.toLowerCase()] = renderText(h.value, ctx);
  let body: string | undefined;
  if (req.bodyType === 'json') {
    body = req.body.trim() ? JSON.stringify(render(JSON.parse(req.body), ctx)) : '{}';
    headers['content-type'] ??= 'application/json';
  } else if (req.bodyType === 'form') {
    const v = req.body.trim() ? render(JSON.parse(req.body), ctx) : {};
    body = new URLSearchParams(formFields(v && typeof v === 'object' ? v : { value: v })).toString();
    headers['content-type'] ??= 'application/x-www-form-urlencoded';
  } else if (req.bodyType === 'text') {
    body = renderText(req.body, ctx);
    headers['content-type'] ??= 'text/plain; charset=utf-8';
  }
  return { method: req.method, url, headers, body, shownBody: body ?? null };
}

/** Troubleshooting suggestion for a failed answer. */
export function apiHint(status: number): string | null {
  if (status === 401) return 'The other system did not accept the credentials. Check the authentication settings and that the key or token is still valid.';
  if (status === 403) return 'The credentials work but are not allowed to do this. Check the key\'s permissions or scopes.';
  if (status === 404) return 'Nothing was found at this address. Check the base address, the version and the endpoint path.';
  if (status === 405) return 'This endpoint does not accept this HTTP method. Check the method in the API documentation.';
  if (status === 400 || status === 422) return 'The other system did not accept the request. Check the query parameters and the body.';
  if (status === 415) return 'The other system does not accept this content type. Check the body type.';
  if (status === 429) return 'The other system is limiting requests. Wait a little, or raise the retries.';
  if (status >= 500) return 'The other system had an error. Try again later; if it keeps happening, contact its support.';
  if (status >= 300 && status < 400) return 'The other system redirected more times than allowed, or without an address.';
  return null;
}

const retryable = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parse(res: SafeResponse, expected: ResponseFormat): { format: 'json' | 'text'; data: unknown; problem: string | null } {
  const looksJson = /json/i.test(res.headers['content-type'] ?? '') || /^\s*[[{]/.test(res.body);
  if (expected === 'text' || (expected === 'auto' && !looksJson)) return { format: 'text', data: undefined, problem: null };
  try { return { format: 'json', data: res.body.trim() ? JSON.parse(res.body) : null, problem: null }; }
  catch { return { format: 'text', data: undefined, problem: res.truncated ? 'The answer was larger than 1 MB and was cut off, so it could not be read as JSON' : 'The answer was expected to be JSON but is not' }; }
}

/** The records in one page: the list at listPath (or the answer itself when it is a list), or the one object there. */
export function recordsOf(data: unknown, listPath: string): unknown[] {
  const at = listPath ? getPath(data, listPath) : data;
  if (Array.isArray(at)) return at;
  if (at === undefined || at === null) return [];
  return [at];
}

/** Takes the chosen fields from one record; without chosen fields the record is kept as it is. */
export function pick(record: unknown, fields: FieldPick[]): Record<string, unknown> {
  if (fields.length === 0) return record && typeof record === 'object' && !Array.isArray(record) ? (record as Record<string, unknown>) : { value: record };
  return Object.fromEntries(fields.map((f) => [f.name, f.path ? getPath(record, f.path) ?? null : record]));
}

/** The Link header's rel="next" address, if any. */
function linkNext(h: string | undefined): string | null {
  if (!h) return null;
  for (const part of h.split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(part);
    if (m) return m[1];
  }
  return null;
}

/**
 * Sends one saved request for real (all pages it is set to fetch) and describes what happened, with every secret
 * removed. It never throws for a failure of the other system; it throws only when the request cannot be built.
 */
export async function callApi(
  integ: { id: string }, cfg: ApiConnectionConfig, req: ApiRequest, secrets: Record<string, string>, http: SafeHttp, opts: CallOptions = {},
): Promise<CallResult> {
  const input = checkInputs(req, opts.inputs);
  const ctx = { ...(opts.context ?? {}), input, connection: { baseUrl: cfg.baseUrl, version: cfg.version.value } };
  const timeoutMs = (req.timeoutSeconds ?? cfg.timeoutSeconds) * 1000;
  const pg = req.pagination;
  const maxPages = pg.type === 'none' ? 1 : Math.min(opts.maxPages ?? pg.maxPages, pg.maxPages);
  const started = Date.now();
  const attempts: CallAttempt[] = [];
  const records: unknown[] = [];
  let used: string[] = [];
  let first: Pick<CallResult, 'request' | 'response' | 'status' | 'data' | 'fields'> | null = null;
  let failure: { status: number | null; error: string; hint: string | null } | null = null;
  let pages = 0;
  let morePages = false;
  let nextUrl: string | null = null;
  let cursor: string | null = null;
  const budgetMs = 45_000;

  for (let page = 0; page < maxPages + 1; page++) {
    const b = build(cfg, req, secrets, ctx);
    if (page > 0) {
      if (pg.type === 'page') b.url.searchParams.set(pg.param!, String((pg.start ?? 1) + page));
      if (pg.type === 'offset') b.url.searchParams.set(pg.param!, String(page * pg.size!));
      if (pg.type === 'cursor') b.url.searchParams.set(pg.param!, cursor!);
      if (pg.type === 'link') {
        const next = new URL(nextUrl!, b.url);
        // The next address must stay on the same site: credentials are never sent anywhere else.
        if (next.origin !== b.url.origin) { failure = { status: null, error: 'The next page is on a different site, so it was not fetched', hint: null }; break; }
        b.url = next;
      }
    } else if (pg.type === 'page' || pg.type === 'offset') {
      if (pg.type === 'page') b.url.searchParams.set(pg.param!, String(pg.start ?? 1));
      else b.url.searchParams.set(pg.param!, '0');
    }
    if ((pg.type === 'page' || pg.type === 'offset') && pg.sizeParam) b.url.searchParams.set(pg.sizeParam, String(pg.size));
    if (page === maxPages) { morePages = true; break; }

    let res: SafeResponse | null = null;
    for (let attempt = 0; attempt <= cfg.retry.attempts; attempt++) {
      if (Date.now() - started > budgetMs) { failure = { status: null, error: 'Stopped: the request took too long overall', hint: 'Lower the number of pages or retries.' }; break; }
      const headers = { ...b.headers };
      const url = new URL(b.url);
      let t0 = Date.now();
      try {
        used = await applyAuth(cfg.auth, secrets, { url, headers }, http, integ.id);
        t0 = Date.now();
        res = await http.send({ method: b.method, url: url.toString(), headers, body: b.body, timeoutMs });
      } catch (e) {
        const blocked = !!(e as { blocked?: boolean }).blocked;
        const msg = explainFailure(e);
        attempts.push({ status: null, error: msg, durationMs: Date.now() - t0 });
        failure = { status: null, error: msg, hint: blocked ? null : 'Check the base address, that the other system is up, and the time limit.' };
        if (page === 0 && !first) first = { request: shown(b, url, headers, used, secrets), response: null, status: null, data: undefined, fields: [] };
        res = null;
        if (blocked || /OAuth token/.test(msg)) break;
        if (attempt < cfg.retry.attempts) await sleep(cfg.retry.delaySeconds * 1000);
        continue;
      }
      attempts.push({ status: res.status, error: null, durationMs: res.durationMs });
      if (page === 0) first = { request: shown(b, url, headers, used, secrets), response: null, status: res.status, data: undefined, fields: [] };
      if (res.status === 401 && cfg.auth.type === 'oauth2' && attempt === 0) { forgetToken(integ.id); continue; }
      if (retryable(res.status) && attempt < cfg.retry.attempts) {
        const after = Number(res.headers['retry-after']);
        await sleep(Math.min(Number.isFinite(after) && after > 0 ? after * 1000 : cfg.retry.delaySeconds * 1000, 10_000));
        continue;
      }
      break;
    }
    if (!res) break;
    const all = [...used, ...Object.values(secrets)];
    const parsed = parse(res, req.responseFormat);
    const response = { headers: maskHeaders(res.headers, all), body: clip(scrub(res.body, all)), truncated: res.truncated, format: parsed.format };
    if (page === 0) first = { ...first!, response, status: res.status, data: parsed.data === undefined ? undefined : scrubJson(parsed.data, all), fields: parsed.data === undefined ? [] : detectFields(scrubJson(parsed.data, all)) };
    if (res.status < 200 || res.status >= 300) {
      failure = { status: res.status, error: `The other system answered ${res.status}`, hint: apiHint(res.status) };
      break;
    }
    if (parsed.problem) { failure = { status: res.status, error: parsed.problem, hint: 'Set the expected answer to text, or check the endpoint.' }; break; }
    failure = null;
    pages++;
    if (parsed.data === undefined) break;
    const list = recordsOf(scrubJson(parsed.data, all), req.listPath);
    records.push(...list);
    // Is there another page?
    if (pg.type === 'none') break;
    if ((pg.type === 'page' || pg.type === 'offset') && list.length < (pg.size ?? 1)) break;
    if (pg.type === 'cursor') {
      const c = getPath(parsed.data, pg.cursorPath!);
      if (c === undefined || c === null || c === '' || c === false) break;
      cursor = String(c);
    }
    if (pg.type === 'link') {
      const n = pg.nextPath ? getPath(parsed.data, pg.nextPath) : linkNext(res.headers.link);
      if (typeof n !== 'string' || !n) break;
      nextUrl = n;
    }
    if (list.length === 0) break;
  }

  const picked = records.slice(0, 1000).map((r) => pick(r, req.fields));
  return {
    ok: !failure && pages > 0,
    status: first?.status ?? null,
    error: failure?.error ?? null,
    hint: failure?.hint ?? null,
    durationMs: Date.now() - started,
    attempts,
    request: first?.request ?? null,
    response: first?.response ?? null,
    data: first?.data,
    fields: first?.fields ?? [],
    records: req.result === 'single' ? picked.slice(0, 1) : picked,
    record: picked[0] ?? null,
    pages,
    morePages,
  };
}

function shown(b: Built, url: URL, headers: Record<string, string>, used: string[], secrets: Record<string, string>) {
  const all = [...used, ...Object.values(secrets)];
  return {
    method: b.method, url: maskUrl(url.toString(), all), headers: maskHeaders(headers, all),
    body: b.shownBody === null ? null : clip(scrub(b.shownBody, all)),
  };
}
