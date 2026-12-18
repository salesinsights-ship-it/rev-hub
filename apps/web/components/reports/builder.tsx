'use client';
// Report builder: choose the record type, what to calculate, how to group it, the date range and filters, and
// the chart. The preview on the right runs the settings as they change; Save keeps them as a report.
import { ColoredSelect } from '@/components/colored-select';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { isAdminRole, useLookups, useMe } from '@/components/lookups';
import { RefPicker } from '@/components/ref-picker';
import { Alert, Badge, Button, Card, Skeleton, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/client';
import { OBJECTS } from '@/lib/objects';
import { downloadCsv, ReportChart, ReportTable, type ChartType, type ReportResult } from './chart';
import '../custom-fields.css';
import './reports.css';

export interface RField { name: string; label: string; kind: 'number' | 'date' | 'category' | 'text' | 'bool' | 'multi'; groupable: boolean; measurable: boolean; values?: { value: string; label: string }[]; ref?: string; custom?: boolean }
export interface RFilter { field: string; op: string; value?: unknown }
export interface Definition {
  measure: { fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; field?: string | null };
  groupBy?: string | null; bucket?: string; dateField?: string | null;
  range?: { preset: string; from?: string | null; to?: string | null };
  filters?: RFilter[]; chart?: ChartType; sort?: 'value_desc' | 'value_asc' | 'label'; limit?: number;
}
export interface SavedReport { id: string; name: string; description: string | null; objectType: string; definition: Definition; visibility: 'private' | 'everyone'; ownerName: string | null; mine: boolean; canEdit: boolean; updatedAt: string }

export const slugOf = (key: string) => OBJECTS.find((o) => o.key === key)?.slug ?? 'deals';
export const isMoney = (d: Definition) => d.measure.fn !== 'count' && (d.measure.field === 'amountInr' || d.measure.field === 'amount');

export const TEMPLATES: { id: string; name: string; hint: string; slug: string; definition: Definition }[] = [
  { id: 'deals-stage', name: 'Deals by stage', hint: 'How many deals sit in each stage', slug: 'deals', definition: { measure: { fn: 'count' }, groupBy: 'stageId', chart: 'bar' } },
  { id: 'value-owner', name: 'Deal value by owner', hint: 'Total amount in INR per salesperson', slug: 'deals', definition: { measure: { fn: 'sum', field: 'amountInr' }, groupBy: 'ownerId', chart: 'bar' } },
  { id: 'closing-month', name: 'Deals closing per month', hint: 'By expected close date, this year', slug: 'deals', definition: { measure: { fn: 'sum', field: 'amountInr' }, groupBy: 'closeDate', bucket: 'month', dateField: 'closeDate', range: { preset: 'this_year' }, chart: 'column' } },
  { id: 'contacts-month', name: 'New contacts per month', hint: 'Contacts added this year', slug: 'contacts', definition: { measure: { fn: 'count' }, groupBy: 'createdAt', bucket: 'month', dateField: 'createdAt', range: { preset: 'this_year' }, chart: 'line' } },
  { id: 'leads-status', name: 'Leads by status', hint: 'Where leads are in qualification', slug: 'leads', definition: { measure: { fn: 'count' }, groupBy: 'status', chart: 'bar' } },
  { id: 'branches-city', name: 'School branches by city', hint: 'Top 20 cities', slug: 'school-branches', definition: { measure: { fn: 'count' }, groupBy: 'city', chart: 'bar', limit: 20 } },
];

const FN = [['count', 'Number of records'], ['sum', 'Total of'], ['avg', 'Average of'], ['min', 'Smallest'], ['max', 'Largest']] as const;
const BUCKETS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year']] as const;
const RANGES = [['all', 'All time'], ['today', 'Today'], ['last_7_days', 'Last 7 days'], ['last_30_days', 'Last 30 days'], ['last_90_days', 'Last 90 days'], ['this_month', 'This month'], ['last_month', 'Last month'], ['this_quarter', 'This quarter'], ['last_quarter', 'Last quarter'], ['this_year', 'This year'], ['last_year', 'Last year'], ['custom', 'Custom dates…']] as const;
const CHARTS: [ChartType, string][] = [['bar', 'Bars'], ['column', 'Columns'], ['line', 'Line'], ['table', 'Table']];
const OPS: Record<RField['kind'], [string, string][]> = {
  category: [['is', 'is any of'], ['is_not', 'is none of'], ['is_empty', 'is empty'], ['is_not_empty', 'is not empty']],
  multi: [['is', 'includes any of'], ['is_not', 'includes none of'], ['is_empty', 'is empty'], ['is_not_empty', 'is not empty']],
  text: [['contains', 'contains'], ['is', 'is'], ['is_not', 'is not'], ['is_empty', 'is empty'], ['is_not_empty', 'is not empty']],
  number: [['gt', 'is more than'], ['lt', 'is less than'], ['is', 'is exactly'], ['is_empty', 'is empty'], ['is_not_empty', 'is not empty']],
  date: [['gt', 'is after'], ['lt', 'is before'], ['is', 'is on'], ['is_empty', 'is empty'], ['is_not_empty', 'is not empty']],
  bool: [['is', 'is']],
};

/** Runs a definition (debounced) and keeps the last good result while the next one loads. */
export function useReportRun(slug: string, definition: Definition | null) {
  const [result, setResult] = useState<ReportResult | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const key = JSON.stringify([slug, definition]);
  const seq = useRef(0);
  useEffect(() => {
    if (!definition) return;
    const n = ++seq.current;
    setLoading(true);
    const h = setTimeout(() => {
      api<ReportResult>('POST', '/reports/run', { objectType: slug, definition })
        .then((r) => { if (n === seq.current) { setResult(r); setError(''); } })
        .catch((e) => { if (n === seq.current) setError(e instanceof ApiError ? e.message : 'Could not run the report'); })
        .finally(() => { if (n === seq.current) setLoading(false); });
    }, 350);
    return () => clearTimeout(h);
  }, [key]);
  return { result, error, loading };
}

function ValueInput({ f, filter, onChange }: { f: RField; filter: RFilter; onChange: (v: unknown) => void }) {
  const lk = useLookups();
  if (filter.op === 'is_empty' || filter.op === 'is_not_empty') return null;
  if (f.kind === 'bool') return <ColoredSelect className="input" aria-label="Value" value={String(filter.value ?? 'true')} onChange={(e) => onChange(e.target.value === 'true')}><option value="true">Yes</option><option value="false">No</option></ColoredSelect>;
  if (f.kind === 'number') return <input className="input" type="number" step="any" aria-label="Value" value={String(filter.value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  if (f.kind === 'date') return <input className="input" type="date" aria-label="Value" value={String(filter.value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  if (f.kind === 'text' && filter.op === 'contains') return <input className="input" aria-label="Value" value={String(filter.value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  const list = Array.isArray(filter.value) ? (filter.value as string[]) : [];
  let options: { value: string; label: string }[] | null = f.values ?? null;
  if (f.ref === 'user') options = lk?.users.map((u) => ({ value: u.id, label: u.name })) ?? [];
  if (f.ref === 'product') options = lk?.products.map((p) => ({ value: p.id, label: p.name })) ?? [];
  if (f.ref === 'pipeline') options = lk?.pipelines.map((p) => ({ value: p.id, label: p.name })) ?? [];
  if (f.ref === 'stage') options = lk?.pipelines.flatMap((p) => p.stages.map((s) => ({ value: s.id, label: `${p.name} · ${s.name}` }))) ?? [];
  if (options) {
    return (
      <div className="cf-chips" role="group" aria-label="Values">
        {options.map((o) => { const on = list.includes(o.value); return <label key={o.value} className={`cf-chip${on ? ' on' : ''}`}><input type="checkbox" checked={on} onChange={() => onChange(on ? list.filter((x) => x !== o.value) : [...list, o.value])} />{o.label}</label>; })}
      </div>
    );
  }
  if (f.ref) return <RefPicker objectKey={f.ref} value={list[0] ?? null} onChange={(id) => onChange(id ? [id] : [])} />;
  return <input className="input" aria-label="Value" placeholder="One value, or several separated by commas" value={list.join(', ')} onChange={(e) => onChange(e.target.value.split(',').map((x) => x.trim()).filter(Boolean))} />;
}

export function ReportBuilder({ report, template }: { report: SavedReport | null; template?: string | null }) {
  const router = useRouter();
  const me = useMe();
  const { toast, confirm } = useFeedback();
  const start = TEMPLATES.find((t) => t.id === template);
  const [slug, setSlug] = useState(report ? slugOf(report.objectType) : start?.slug ?? 'deals');
  const [name, setName] = useState(report?.name ?? start?.name ?? 'Untitled report');
  const [description, setDescription] = useState(report?.description ?? '');
  const [visibility, setVisibility] = useState<'private' | 'everyone'>(report?.visibility ?? 'private');
  const [d, setD] = useState<Definition>(report?.definition ?? start?.definition ?? { measure: { fn: 'count' }, groupBy: null, chart: 'bar' });
  const [fields, setFields] = useState<RField[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [dirty, setDirty] = useState(!report);
  const { result, error, loading } = useReportRun(slug, fields ? d : null);
  const readOnly = !!report && !report.canEdit;
  const canShare = !!me && me.role !== 'Read Only';

  useEffect(() => { setFields(null); api<RField[]>('GET', `/reports/fields?objectType=${slug}`).then(setFields).catch((e) => toast((e as Error).message, 'danger')); }, [slug, toast]);
  const upd = (p: Partial<Definition>) => { setD((x) => ({ ...x, ...p })); setDirty(true); };
  const byName = useMemo(() => new Map((fields ?? []).map((f) => [f.name, f])), [fields]);
  const group = d.groupBy ? byName.get(d.groupBy) : undefined;
  const dates = (fields ?? []).filter((f) => f.kind === 'date');
  const numbers = (fields ?? []).filter((f) => f.measurable);
  const preset = d.range?.preset ?? 'all';
  const o = OBJECTS.find((x) => x.slug === slug)!;

  async function save(asCopy = false) {
    setSaveError(''); setSaving(true);
    try {
      const body = { name, description: description || null, visibility, definition: d, objectType: slug };
      if (report && !asCopy && report.canEdit) {
        await api('PATCH', `/reports/${report.id}`, body);
        toast('Report saved.'); setDirty(false); router.refresh();
      } else {
        const r = await api<{ id: string }>('POST', '/reports', asCopy ? { ...body, name: report ? `${name} (copy)` : name, visibility: 'private' } : body);
        toast(asCopy ? 'Copy saved to your reports.' : 'Report saved.'); setDirty(false);
        router.replace(`/reports/${r.id}`);
      }
    } catch (e) { setSaveError(e instanceof ApiError ? e.message : 'Could not save'); } finally { setSaving(false); }
  }

  const missing = (n: string | null | undefined) => !!n && !!fields && !byName.has(n);
  return (
    <>
      <header className="page-header">
        <div className="page-header-text">
          <a className="back-link" href="/reports" onClick={(e) => { e.preventDefault(); router.push('/reports'); }}>← Reports</a>
          <input className="rp-title-input" aria-label="Report name" value={name} maxLength={160} readOnly={readOnly} onChange={(e) => { setName(e.target.value); setDirty(true); }} />
          <div className="rp-card-meta">
            <Badge>{o.plural}</Badge>
            {report && <span>By {report.mine ? 'you' : report.ownerName}</span>}
            {visibility === 'everyone' && <Badge tone="info">Shared with everyone</Badge>}
            {readOnly && <Badge tone="warning">View only. Save a copy to change it.</Badge>}
            {dirty && !readOnly && <Badge tone="warning">Not saved</Badge>}
          </div>
        </div>
        <div className="page-actions">
          {result && <Button icon="download" onClick={() => downloadCsv(name, result)}>Download CSV</Button>}
          {report && <Button onClick={() => save(true)} disabled={saving}>Save a copy</Button>}
          {report?.canEdit && <Button variant="ghost" icon="trash" onClick={async () => {
            if (!(await confirm({ title: `Delete the report “${report.name}”?`, body: 'Only the report settings are removed. No records are changed.', confirm: 'Delete report', danger: true }))) return;
            try { await api('DELETE', `/reports/${report.id}`); toast('Report deleted.'); router.push('/reports'); } catch (e) { toast((e as Error).message, 'danger'); }
          }}>Delete</Button>}
          {!readOnly && <Button variant="primary" loading={saving} onClick={() => save(false)}>{report ? 'Save' : 'Save report'}</Button>}
        </div>
      </header>
      {saveError && <Alert>{saveError}</Alert>}

      <div className="rp-builder">
        <Card className="rp-settings" label="Report settings">
          <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <div className="rp-section">
              <h3>Records</h3>
              <ColoredSelect className="input" aria-label="Record type" value={slug} onChange={(e) => { setSlug(e.target.value); upd({ measure: { fn: 'count' }, groupBy: null, dateField: null, range: { preset: 'all' }, filters: [] }); }}>
                {OBJECTS.map((x) => <option key={x.slug} value={x.slug}>{x.plural}</option>)}
              </ColoredSelect>
            </div>
            <div className="rp-section">
              <h3>Show</h3>
              <div className="rp-inline">
                <ColoredSelect className="input" aria-label="Calculation" value={d.measure.fn} onChange={(e) => { const fn = e.target.value as Definition['measure']['fn']; upd({ measure: fn === 'count' ? { fn } : { fn, field: d.measure.field ?? numbers[0]?.name ?? null } }); }}>
                  {FN.map(([v, l]) => <option key={v} value={v} disabled={v !== 'count' && numbers.length === 0}>{l}</option>)}
                </ColoredSelect>
                {d.measure.fn !== 'count' && (
                  <ColoredSelect className="input" aria-label="Number field" value={d.measure.field ?? ''} onChange={(e) => upd({ measure: { ...d.measure, field: e.target.value } })}>
                    {numbers.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
                  </ColoredSelect>
                )}
              </div>
              {d.measure.fn !== 'count' && numbers.length === 0 && <small className="muted">{o.plural} have no number fields. Add one in Settings, Custom fields.</small>}
            </div>
            <div className="rp-section">
              <h3>Group by</h3>
              <ColoredSelect className="input" aria-label="Group by" value={d.groupBy ?? ''} onChange={(e) => { const g = byName.get(e.target.value); upd({ groupBy: e.target.value || null, bucket: g?.kind === 'date' ? d.bucket ?? 'month' : undefined, chart: !e.target.value ? 'table' : g?.kind === 'date' ? (d.chart === 'bar' ? 'column' : d.chart ?? 'line') : d.chart === 'line' || d.chart === 'table' ? 'bar' : d.chart }); }}>
                <option value="">Nothing (one total)</option>
                {(fields ?? []).filter((f) => f.groupable).map((f) => <option key={f.name} value={f.name}>{f.label}{f.custom ? ' (custom)' : ''}</option>)}
              </ColoredSelect>
              {group?.kind === 'date' && (
                <div className="segmented rp-segmented" role="group" aria-label="Group dates by">
                  {BUCKETS.map(([v, l]) => <button key={v} type="button" aria-pressed={(d.bucket ?? 'month') === v} onClick={() => upd({ bucket: v })}>{l}</button>)}
                </div>
              )}
              {d.groupBy && group?.kind !== 'date' && (
                <div className="rp-inline">
                  <ColoredSelect className="input" aria-label="Order" value={d.sort ?? 'value_desc'} onChange={(e) => upd({ sort: e.target.value as Definition['sort'] })}>
                    <option value="value_desc">Largest first</option><option value="value_asc">Smallest first</option><option value="label">A to Z</option>
                  </ColoredSelect>
                  <ColoredSelect className="input" aria-label="How many groups" value={d.limit ?? 20} onChange={(e) => upd({ limit: Number(e.target.value) })}>
                    {[5, 10, 20, 50, 100].map((n) => <option key={n} value={n}>Top {n}</option>)}
                  </ColoredSelect>
                </div>
              )}
            </div>
            <div className="rp-section">
              <h3>Date range</h3>
              <ColoredSelect className="input" aria-label="Date range" value={preset} onChange={(e) => upd({ range: { preset: e.target.value }, dateField: e.target.value === 'all' ? null : d.dateField ?? (group?.kind === 'date' ? group.name : 'createdAt') })}>
                {RANGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </ColoredSelect>
              {preset !== 'all' && (
                <label className="field"><span>Using</span>
                  <ColoredSelect className="input" value={d.dateField ?? 'createdAt'} onChange={(e) => upd({ dateField: e.target.value })}>{dates.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}</ColoredSelect>
                </label>
              )}
              {preset === 'custom' && (
                <div className="rp-inline">
                  <label className="field"><span>From</span><input className="input" type="date" value={d.range?.from ?? ''} onChange={(e) => upd({ range: { ...d.range!, from: e.target.value || null } })} /></label>
                  <label className="field"><span>To</span><input className="input" type="date" value={d.range?.to ?? ''} onChange={(e) => upd({ range: { ...d.range!, to: e.target.value || null } })} /></label>
                </div>
              )}
            </div>
            <div className="rp-section">
              <h3>Filters</h3>
              {(d.filters ?? []).map((flt, i) => {
                const f = byName.get(flt.field);
                const set = (p: Partial<RFilter>) => upd({ filters: d.filters!.map((x, j) => (j === i ? { ...x, ...p } : x)) });
                return (
                  <div key={i} className="rp-filter">
                    <div className="rp-filter-head">
                      <ColoredSelect className="input" aria-label="Filter field" value={flt.field} onChange={(e) => { const nf = byName.get(e.target.value)!; set({ field: e.target.value, op: OPS[nf.kind][0][0], value: nf.kind === 'bool' ? true : undefined }); }}>
                        {missing(flt.field) && <option value={flt.field}>(removed field)</option>}
                        {(fields ?? []).map((x) => <option key={x.name} value={x.name}>{x.label}</option>)}
                      </ColoredSelect>
                      <button type="button" className="cf-filter-x" aria-label="Remove filter" onClick={() => upd({ filters: d.filters!.filter((_, j) => j !== i) })}>×</button>
                    </div>
                    {f && <ColoredSelect className="input" aria-label="Condition" value={flt.op} onChange={(e) => set({ op: e.target.value, value: f.kind === 'bool' ? flt.value ?? true : e.target.value === 'contains' || flt.op === 'contains' ? undefined : flt.value })}>{OPS[f.kind].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</ColoredSelect>}
                    {f && <ValueInput f={f} filter={flt} onChange={(value) => set({ value })} />}
                  </div>
                );
              })}
              {fields && <Button size="sm" icon="plus" type="button" onClick={() => { const f = fields[0]; upd({ filters: [...(d.filters ?? []), { field: f.name, op: OPS[f.kind][0][0] }] }); }}>Add filter</Button>}
            </div>
            <div className="rp-section">
              <h3>Chart</h3>
              <div className="segmented rp-segmented" role="group" aria-label="Chart type">
                {CHARTS.map(([v, l]) => <button key={v} type="button" aria-pressed={(d.chart ?? 'bar') === v} disabled={!d.groupBy && v !== 'table'} onClick={() => upd({ chart: v })}>{l}</button>)}
              </div>
            </div>
            <div className="rp-section">
              <h3>About and sharing</h3>
              <textarea className="input cf-textarea" rows={2} maxLength={500} aria-label="Description" placeholder="What this report is for (optional)" value={description} onChange={(e) => { setDescription(e.target.value); setDirty(true); }} />
              <ColoredSelect className="input" aria-label="Who can see this report" value={visibility} disabled={!canShare || (!!report && !report.mine && !isAdminRole(me?.role))} onChange={(e) => { setVisibility(e.target.value as 'private' | 'everyone'); setDirty(true); }}>
                <option value="private">Only me</option><option value="everyone">Everyone in the CRM</option>
              </ColoredSelect>
              <small className="muted">Everyone sees only the records their own role allows, so a shared report never shows more than that.</small>
            </div>
          </fieldset>
        </Card>

        <Card className="rp-preview" label="Report preview">
          <div className="rp-preview-head">
            <div>
              <h2>{result?.measureLabel ?? 'Preview'}{result?.groupLabel ? ` by ${result.groupLabel.toLowerCase()}` : ''}</h2>
              {result && <p>{result.total.count.toLocaleString('en-IN')} matching record{result.total.count === 1 ? '' : 's'}{result.range.from || result.range.to ? ` · ${result.range.from ?? 'start'} to ${result.range.to ?? 'today'}` : ''}{result.other ? ` · ${result.other.groups} smaller groups folded into Other` : ''}</p>}
            </div>
            {loading && <span className="spinner" aria-label="Updating" />}
          </div>
          {error && <Alert>{error}</Alert>}
          {!result && !error && <div className="stack-sm" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={18} width={`${90 - i * 12}%`} />)}</div>}
          {result && (
            <div className={loading ? 'rp-stale stack' : 'stack'}>
              <ReportChart result={result} chart={d.chart ?? 'bar'} money={isMoney(d)} />
              <ReportTable result={result} money={isMoney(d)} />
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
