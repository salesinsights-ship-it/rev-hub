// Custom fields on the screens. The API names them "props.<key>" and keeps their values in each record's props.
import { when, type Row } from './objects';

export const CUSTOM = 'props.';
export const isCustom = (name: string) => name.startsWith(CUSTOM);

/** A field's value on a record: built-in fields are on the row, custom ones inside props. */
export function valueOf(r: Record<string, unknown>, name: string): unknown {
  if (!isCustom(name)) return r[name];
  const props = (r.props ?? {}) as Record<string, unknown>;
  return props[name.slice(CUSTOM.length)];
}

/** A record with its custom values copied up as "props.<key>", so a form can treat them like other fields. */
export function flatten(r: Row | Record<string, unknown>): Record<string, unknown> {
  const props = (r.props ?? {}) as Record<string, unknown>;
  return { ...r, ...Object.fromEntries(Object.entries(props).map(([k, v]) => [CUSTOM + k, v])) };
}

/** How a custom value reads on screen. */
export function customDisplay(type: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (type === 'checkbox') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.join(', ');
  if (type === 'date') return when(v);
  if (type === 'number') return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 });
  return String(v);
}

export const CUSTOM_TYPES: { value: string; label: string; hint: string }[] = [
  { value: 'text', label: 'Short text', hint: 'A line of text, up to 500 characters' },
  { value: 'textarea', label: 'Long text', hint: 'Notes, up to 5,000 characters' },
  { value: 'number', label: 'Number', hint: 'Can be added up and averaged in reports' },
  { value: 'date', label: 'Date', hint: 'Can be grouped by month in reports' },
  { value: 'dropdown', label: 'Dropdown (pick one)', hint: 'One choice from a list you set' },
  { value: 'multi_select', label: 'Multiple choice (pick several)', hint: 'Several choices from a list you set' },
  { value: 'checkbox', label: 'Yes / no', hint: 'A tick box' },
  { value: 'email', label: 'Email', hint: 'Checked to be a valid email' },
  { value: 'phone', label: 'Phone', hint: 'Saved in +91 format' },
  { value: 'url', label: 'Web link', hint: 'A website address' },
];
