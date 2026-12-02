// Variables and payload templates, shared by outgoing webhooks, API requests and (later) the automation builder.
//
// A template is any JSON value. Inside strings, {{path}} is replaced by the value at that path in the context,
// for example {{record.email}}, {{event.type}}, {{changes.stageId.to}} or {{webhook.payload.lead.email}}.
// - A string that is exactly one variable keeps the value's own type: "{{record.amount}}" becomes 50000, not "50000",
//   and an object or list stays an object or list.
// - {{path ?? "fallback"}} uses the fallback when the value is empty.
// - Paths use dots; list items by number: {{api.response.data.items.0.id}}. Keys with dots, as custom fields have
//   ("props.size"), are found too: {{record.props.size}}.

export type Context = Record<string, unknown>;

const VAR = /\{\{\s*([^{}]+?)\s*\}\}/g;
const ONLY = /^\{\{\s*([^{}]+?)\s*\}\}$/;

/** Value at a dotted path. Tries the longest matching key first, so keys that contain dots still work. */
export function getPath(ctx: unknown, path: string): unknown {
  const parts = path.split('.').filter((p) => p !== '');
  let cur: unknown = ctx;
  let i = 0;
  while (i < parts.length) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    let found = false;
    for (let j = parts.length; j > i; j--) {
      const key = parts.slice(i, j).join('.');
      if (Object.prototype.hasOwnProperty.call(cur, key)) {
        cur = (cur as Record<string, unknown>)[key];
        i = j;
        found = true;
        break;
      }
    }
    if (!found) return undefined;
  }
  return cur;
}

function parseExpr(expr: string): { path: string; fallback?: unknown } {
  const m = /^(.+?)\s*\?\?\s*(.+)$/.exec(expr);
  if (!m) return { path: expr.trim() };
  let fallback: unknown = m[2].trim();
  try { fallback = JSON.parse(m[2].trim()); } catch { /* bare word: keep as text */ }
  return { path: m[1].trim(), fallback };
}

const empty = (v: unknown) => v === undefined || v === null || v === '';

function evalExpr(expr: string, ctx: Context): unknown {
  const { path, fallback } = parseExpr(expr);
  const v = getPath(ctx, path);
  return empty(v) && fallback !== undefined ? fallback : v;
}

function toText(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Fills in every variable in a template. Missing values become null (whole-string variables) or empty text. */
export function render(template: unknown, ctx: Context): unknown {
  if (typeof template === 'string') {
    const only = ONLY.exec(template);
    if (only) {
      const v = evalExpr(only[1], ctx);
      return v === undefined ? null : v instanceof Date ? v.toISOString() : v;
    }
    return template.replace(VAR, (_, e: string) => toText(evalExpr(e, ctx)));
  }
  if (Array.isArray(template)) return template.map((t) => render(t, ctx));
  if (template && typeof template === 'object') {
    return Object.fromEntries(Object.entries(template as Record<string, unknown>).map(([k, v]) => [render(k, ctx) as string, render(v, ctx)]));
  }
  return template;
}

/** Text with variables filled in (for URLs, headers, query values). */
export const renderText = (template: string, ctx: Context) => template.replace(VAR, (_, e: string) => toText(evalExpr(e, ctx)));

/** Every variable path used in a template (to check that each one exists). */
export function variablesIn(template: unknown): string[] {
  const out = new Set<string>();
  const walk = (t: unknown) => {
    if (typeof t === 'string') for (const m of t.matchAll(VAR)) out.add(parseExpr(m[1]).path);
    else if (Array.isArray(t)) t.forEach(walk);
    else if (t && typeof t === 'object') for (const [k, v] of Object.entries(t)) { walk(k); walk(v); }
  };
  walk(template);
  return [...out];
}

export interface DetectedField { path: string; type: 'text' | 'number' | 'boolean' | 'object' | 'list' | 'empty'; sample: unknown }

/**
 * Every field in a JSON value, with its type and an example, for mapping screens.
 * Lists show their first item as ".0" plus the list itself.
 */
export function detectFields(value: unknown, prefix = '', out: DetectedField[] = [], depth = 0): DetectedField[] {
  if (depth > 12 || out.length > 500) return out;
  const type = Array.isArray(value) ? 'list' : value === null || value === undefined ? 'empty' : typeof value === 'object' ? 'object' : typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'text';
  if (prefix) out.push({ path: prefix, type, sample: type === 'object' || type === 'list' ? undefined : value });
  if (type === 'object') for (const [k, v] of Object.entries(value as Record<string, unknown>)) detectFields(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  if (type === 'list' && (value as unknown[]).length > 0) detectFields((value as unknown[])[0], `${prefix}.0`, out, depth + 1);
  return out;
}

/** Turns a nested object into form fields: {a: {b: 1}, c: [1, 2]} becomes a[b]=1, c[0]=1, c[1]=2. */
export function formFields(value: unknown, prefix = '', out: [string, string][] = []): [string, string][] {
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) formFields(v, prefix ? `${prefix}[${k}]` : k, out);
  } else if (prefix) {
    out.push([prefix, toText(value)]);
  }
  return out;
}
