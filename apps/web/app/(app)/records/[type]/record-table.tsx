'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { OBJECT_ICON } from '@/components/command-palette';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, ButtonLink, Dialog, EmptyState, PageHeader, Skeleton, SkeletonRows, toneFor, useFeedback } from '@/components/ui';
import { RecordForm } from '@/components/record-form';
import { RefPicker } from '@/components/ref-picker';
import { BulkBar, ViewsMenu } from '@/components/table-tools';
import { SendEmailButton } from '@/components/send-email-button';
import { SendWhatsAppButton } from '@/components/send-whatsapp-button';
import { ColumnsMenu, CustomFilters, customCell, saveColumns, savedColumns } from '@/components/custom-fields';
import { isCustom, valueOf } from '@/lib/custom';
import { isAdminRole, useFields, useLookups, useMe } from '@/components/lookups';
import { api, downloadCsv, qs } from '@/lib/client';
import { bySlug, cell, LEAD_STATUS, type Column, type ObjectUi, type Refs, type Row } from '@/lib/objects';

interface Page { rows: Row[]; total: number; limit: number; offset: number; refs: Refs }
type View = 'table' | 'cards' | 'board';
const VIEW_LABEL: Record<View, string> = { table: 'Table', cards: 'Cards', board: 'Board' };
const VIEW_ICON = { table: 'table', cards: 'grid', board: 'board' } as const;
/** Leads have a fixed set of statuses, so they can be laid out as a board. */
const viewsFor = (key: string): View[] => (key === 'lead' ? ['table', 'cards', 'board'] : ['table', 'cards']);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
const SORTABLE: Record<string, string> = { name: '', updatedAt: 'updatedAt', createdAt: 'createdAt', amount: 'amount', closeDate: 'closeDate', city: 'city', state: 'state', email: 'email', designation: 'designation', status: 'status', branchCount: '' };

export function RecordTable({ slug }: { slug: string }) {
  const o = bySlug(slug)!;
  const router = useRouter();
  const sp = useSearchParams();
  const me = useMe();
  const lk = useLookups();
  const fields = useFields(slug);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [dealLinks, setDealLinks] = useState<{ branchId: string | null; contactId: string | null }>({ branchId: null, contactId: null });
  const [q, setQ] = useState(sp.get('q') ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const { toast, confirm } = useFeedback();

  // Table, cards or board: from the address (so a link keeps it), else the last one used for this list in this browser.
  const views = viewsFor(o.key);
  const [savedView, setSavedView] = useState<View>('table');
  useEffect(() => { try { const v = localStorage.getItem(`crm.view.${slug}`) as View | null; if (v && views.includes(v)) setSavedView(v); } catch { /* storage off */ } }, [slug]); // views depends only on slug
  const urlView = sp.get('view') as View | null;
  const binView0 = sp.get('deleted') === '1';
  const view: View = binView0 ? 'table' : urlView && views.includes(urlView) ? urlView : savedView;

  const params: Record<string, string> = {
    q: sp.get('q') ?? '', limit: sp.get('limit') ?? (view === 'board' ? '200' : '50'), offset: sp.get('offset') ?? '0', sort: sp.get('sort') ?? '', dir: sp.get('dir') ?? '',
    deleted: sp.get('deleted') ?? '', ...Object.fromEntries(o.filters.map((f) => [f, sp.get(f) ?? ''])),
    ...Object.fromEntries([...sp.entries()].filter(([k]) => isCustom(k))),
  };
  const customKeys = Object.keys(params).filter(isCustom);
  const filterKeys = [...o.filters, ...customKeys];
  const [extraCols, setExtraCols] = useState<string[]>([]);
  useEffect(() => { setExtraCols(savedColumns(slug)); }, [slug]);
  const setCols = (c: string[]) => { setExtraCols(c); saveColumns(slug, c); };
  const customCols = (fields ?? []).filter((f) => f.custom && extraCols.includes(f.name));
  const key = qs(params);
  const go = useCallback((changes: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k); }
    if (!('offset' in changes)) next.delete('offset');
    router.replace(`/records/${slug}?${next.toString()}`);
  }, [router, slug, sp]);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError(''); setPage(null);
    setSelected(new Set()); setAllMatching(false);
    api<Page>('GET', `/records/${slug}?${key}`).then(setPage).catch((e) => { setPage(null); setError(e.message); });
  }, [slug, key, attempt]);
  const reload = () => api<Page>('GET', `/records/${slug}?${key}`).then(setPage);
  useEffect(() => { const h = setTimeout(() => { if (q !== (sp.get('q') ?? '')) go({ q }); }, 300); return () => clearTimeout(h); }, [q, go, sp]);

  const admin = isAdminRole(me?.role);
  const sortBy = (k: string) => {
    const s = SORTABLE[k] ?? k;
    if (!s) return;
    go({ sort: s, dir: params.sort === s && params.dir !== 'desc' ? 'desc' : 'asc' });
  };
  const from = page ? page.offset + 1 : 0;
  const to = page ? Math.min(page.offset + page.limit, page.total) : 0;
  const binView = params.deleted === '1';
  const role = me?.role ?? '';
  const canBulk = !!me && !['Read Only', 'Manager'].includes(role) && !binView;
  const canExport = admin || role === 'Sales Manager';
  const filterNow = Object.fromEntries(Object.entries(params).filter(([k, v]) => v && !['limit', 'offset', 'sort', 'dir', 'deleted'].includes(k)));
  const target = allMatching ? { q: params.q || undefined, filters: Object.fromEntries(filterKeys.map((f) => [f, params[f] || undefined])) } : { ids: [...selected] };
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pageIds = page?.rows.map((r) => r.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const canCreate = !binView && !!me && me.role !== 'Read Only' && me.role !== 'Manager';
  const filtersOn = Object.keys(filterNow).length > 0;
  const chooseView = (v: View) => { try { localStorage.setItem(`crm.view.${slug}`, v); } catch { /* storage off */ } setSavedView(v); go({ view: v === 'table' ? null : v, limit: null }); };
  const cardProps = { o, slug, canBulk, selected, allMatching, onToggle: toggle };
  const colCount = o.columns.length + customCols.length + (canBulk ? 1 : 0) + (binView ? 1 : 0);

  // "New" from the command palette (?new=1) or the N key.
  useEffect(() => { if (sp.get('new') === '1' && canCreate) { setCreating(true); go({ new: null }); } }, [sp, canCreate, go]);
  useEffect(() => {
    const open = () => { if (canCreate) setCreating(true); };
    window.addEventListener('crm:new', open);
    return () => window.removeEventListener('crm:new', open);
  }, [canCreate]);

  // Large exports come down in parts and are joined in the browser (a single response is capped by the hosting).
  const [exporting, setExporting] = useState<string | null>(null);
  async function exportNow() {
    setExporting('Exporting…');
    try {
      const rows = await downloadCsv(`/records/${slug}/export?${qs({ ...filterNow, ids: selected.size && !allMatching ? [...selected].join(',') : undefined })}`,
        (done, total) => setExporting(total > 4000 ? `Exporting ${done.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')}…` : 'Exporting…'));
      toast(`Exported ${rows.toLocaleString('en-IN')} ${rows === 1 ? o.singular.toLowerCase() : o.plural.toLowerCase()}.`);
    } catch (e) {
      toast((e as Error).message, 'danger');
    } finally {
      setExporting(null);
    }
  }

  return (
    <>
      <PageHeader
        title={binView ? `Recycle bin: ${o.plural.toLowerCase()}` : o.plural}
        description={binView ? 'Deleted records stay here for 90 days. Restore puts a record back with its history.' : undefined}
        actions={<>
          {o.key === 'deal' && !binView && <ButtonLink href="/deals/board" icon="board">Board</ButtonLink>}
          {canExport && !binView && <Button icon="download" disabled={exporting !== null} onClick={exportNow}>{exporting ?? `Export${selected.size && !allMatching ? ` ${selected.size}` : ''}`}</Button>}
          {canExport && !binView && <ButtonLink href={`/import?type=${slug}`} icon="upload">Import</ButtonLink>}
          {admin && <Button variant="ghost" icon={binView ? 'chevronLeft' : 'bin'} onClick={() => go({ deleted: binView ? null : '1' })}>{binView ? 'Back to list' : 'Recycle bin'}</Button>}
          {canCreate && <Button variant="primary" icon="plus" onClick={() => setCreating(true)} title="New (N)">New {o.singular.toLowerCase()}</Button>}
        </>}
      />

      {canBulk && fields && page && (selected.size > 0 || allMatching) && (
        <BulkBar slug={slug} fields={fields} count={selected.size} total={page.total} allMatching={allMatching} onAllMatching={() => setAllMatching(true)}
          target={target} canDelete={admin || role === 'Sales Manager'} onClear={() => { setSelected(new Set()); setAllMatching(false); }}
          onDone={(m) => { toast(m); setSelected(new Set()); setAllMatching(false); reload(); }}
          extra={o.key === 'contact' && <><SendEmailButton target={target} /><SendWhatsAppButton target={target} /></>} />
      )}

      <section className="card card-flush" aria-label={`${o.plural} table`}>
        <div className="filter-bar">
          <input className="input input-search" type="search" data-page-search aria-label={`Search ${o.plural.toLowerCase()}`} placeholder={`Search ${o.plural.toLowerCase()}  ( / )`} value={q} onChange={(e) => setQ(e.target.value)} />
          {!binView && <ViewsMenu slug={slug} canShare={role !== 'Read Only'} current={{ filter: filterNow, sort: params.sort ? { key: params.sort, dir: params.dir === 'desc' ? 'desc' : 'asc' } : null, columns: extraCols }}
            onApply={(v) => { const reset = Object.fromEntries(['q', 'sort', 'dir', ...filterKeys].map((k) => [k, null])); if (v?.columns?.length) setCols(v.columns.filter(isCustom)); setQ(v?.filter.q ?? ''); go({ ...reset, ...(v ? { ...v.filter, sort: v.sort?.key ?? null, dir: v.sort?.dir ?? null } : {}) }); toast(v ? `Showing “${v.name}”.` : 'Showing all records.', 'info'); }} />}
          <select className="input" aria-label="Owner" value={params.ownerId} onChange={(e) => go({ ownerId: e.target.value })}>
            <option value="">Any owner</option>
            {me && <option value={me.id}>Me</option>}
            {lk?.users.filter((u) => u.id !== me?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            <option value="none">No owner</option>
          </select>
          {fields && o.filters.filter((f) => f !== 'ownerId').map((f) => {
            const def = fields?.find((x) => x.name === f);
            if (f === 'pipelineId') return <select key={f} className="input" aria-label="Pipeline" value={params.pipelineId} onChange={(e) => go({ pipelineId: e.target.value })}><option value="">Any pipeline</option>{lk?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
            if (f === 'productId') return <select key={f} className="input" aria-label="Product" value={params.productId} onChange={(e) => go({ productId: e.target.value })}><option value="">Any product</option>{lk?.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
            if (def?.values) return <select key={f} className="input" aria-label={def.label} value={params[f]} onChange={(e) => go({ [f]: e.target.value })}><option value="">Any {def.label.toLowerCase()}</option>{def.values.map((x) => <option key={x} value={x}>{LEAD_STATUS[x] ?? x}</option>)}</select>;
            return <input key={`${f}:${params[f]}`} className="input" aria-label={def?.label ?? f} placeholder={def?.label ?? f} defaultValue={params[f]} onBlur={(e) => go({ [f]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') go({ [f]: e.currentTarget.value }); }} />;
          })}
          {fields && <CustomFilters fields={fields} values={params} onChange={(k, v) => go({ [k]: v })} />}
          {fields && view === 'table' && <ColumnsMenu fields={fields} shown={extraCols} onChange={setCols} />}
          {!binView && <div className="segmented view-switch" role="group" aria-label="Show as">
            {views.map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => chooseView(v)} title={`Show as ${VIEW_LABEL[v].toLowerCase()}`}><Icon name={VIEW_ICON[v]} size={14} /><span>{VIEW_LABEL[v]}</span></button>)}
          </div>}
          {filtersOn && <button className="link-btn chip-clear" onClick={() => { setQ(''); go(Object.fromEntries(['q', ...filterKeys].map((k) => [k, null]))); }}>Clear filters</button>}
        </div>

        {error ? (
          <div className="pad"><Alert onRetry={() => setAttempt((n) => n + 1)}>Could not load {o.plural.toLowerCase()}: {error}</Alert></div>
        ) : page && page.rows.length === 0 ? (
          <EmptyState icon={OBJECT_ICON[o.key]} title={filtersOn ? 'Nothing matches' : binView ? 'The recycle bin is empty' : `No ${o.plural.toLowerCase()} yet`}
            action={filtersOn ? <Button size="sm" onClick={() => { setQ(''); go(Object.fromEntries(['q', ...filterKeys].map((k) => [k, null]))); }}>Clear filters</Button>
              : canCreate ? <div className="toolbar center"><Button variant="primary" size="sm" icon="plus" onClick={() => setCreating(true)}>New {o.singular.toLowerCase()}</Button>{canExport && <ButtonLink size="sm" href={`/import?type=${slug}`} icon="upload">Import a CSV</ButtonLink>}</div> : undefined}>
            {filtersOn ? 'Try a different search or remove a filter.' : binView ? undefined : `Add your first ${o.singular.toLowerCase()}, or bring existing ones in from a spreadsheet.`}
          </EmptyState>
        ) : view === 'cards' ? (
          <div className="record-cards" aria-busy={!page || undefined}>
            {!page && <SkeletonCards />}
            {page?.rows.map((r) => <RecordCard key={r.id} row={r} refs={page.refs} {...cardProps} />)}
          </div>
        ) : view === 'board' ? (
          <div className="board record-board" aria-busy={!page || undefined}>
            {Object.entries(LEAD_STATUS).map(([status, label]) => {
              const rows = page?.rows.filter((r) => r.status === status) ?? [];
              return (
                <section key={status} className="lane" aria-label={label}>
                  <header><span className="lane-name"><Badge tone={toneFor(status)}>{label}</Badge><span className="lane-count">{page ? rows.length : '…'}</span></span></header>
                  {!page && <><Skeleton height={92} /><Skeleton height={92} /></>}
                  {page && rows.length === 0 && <div className="lane-empty">None on this page</div>}
                  {page && rows.map((r) => <RecordCard key={r.id} row={r} refs={page.refs} {...cardProps} compact />)}
                </section>
              );
            })}
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>{canBulk && <th className="check"><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={() => setSelected(allOnPage ? new Set() : new Set(pageIds))} /></th>}{o.columns.map((c) => {
                  const s = SORTABLE[c.key] ?? c.key;
                  const active = s && params.sort === s;
                  return <th key={c.key} className={c.kind === 'money' ? 'num' : undefined} aria-sort={active ? (params.dir === 'desc' ? 'descending' : 'ascending') : undefined}>{s ? <button className="th-btn" onClick={() => sortBy(c.key)}>{c.label}{active ? <Icon name="chevronDown" size={12} className={params.dir === 'desc' ? undefined : 'flip'} /> : null}</button> : c.label}</th>;
                })}{customCols.map((f) => {
                  const active = params.sort === f.name;
                  return <th key={f.name} className={f.type === 'number' ? 'num' : undefined} aria-sort={active ? (params.dir === 'desc' ? 'descending' : 'ascending') : undefined}><button className="th-btn" onClick={() => sortBy(f.name)}>{f.label}{active ? <Icon name="chevronDown" size={12} className={params.dir === 'desc' ? undefined : 'flip'} /> : null}</button></th>;
                })}{binView && <th />}</tr>
              </thead>
              <tbody>
                {!page && <SkeletonRows cols={colCount} />}
                {page?.rows.map((r) => (
                  <tr key={r.id} className={selected.has(r.id) || allMatching ? 'selected' : undefined}>
                    {canBulk && <td className="check"><input type="checkbox" aria-label={`Select ${o.title(r)}`} checked={allMatching || selected.has(r.id)} disabled={allMatching} onChange={() => toggle(r.id)} /></td>}
                    {o.columns.map((c, i) => (
                      <td key={c.key} className={c.kind === 'money' ? 'num' : undefined}>{i === 0 && !binView ? <Link className="row-title" href={`/records/${slug}/${r.id}`}>{cell(o, c, r, page.refs) || 'Untitled'}</Link> : c.kind === 'status' ? <Badge tone={toneFor(String(r.status))}>{cell(o, c, r, page.refs)}</Badge> : cell(o, c, r, page.refs) || <span className="muted">—</span>}</td>
                    ))}
                    {customCols.map((f) => { const v = customCell(f, valueOf(r, f.name)); return <td key={f.name} className={f.type === 'number' ? 'num' : undefined}>{v || <span className="muted">—</span>}</td>; })}
                    {binView && <td><Button size="sm" onClick={async () => { try { await api('POST', `/records/${slug}/${r.id}/restore`); setPage((p) => p && { ...p, rows: p.rows.filter((x) => x.id !== r.id), total: p.total - 1 }); toast(`${o.title(r) || o.singular} restored.`); } catch (e) { toast((e as Error).message, 'danger'); } }}>Restore</Button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page && page.total > 0 && (
          <div className="table-foot">
            <span>{from.toLocaleString('en-IN')}–{to.toLocaleString('en-IN')} of {page.total.toLocaleString('en-IN')}</span>
            <div className="pager">
              <select className="input compact" aria-label="Rows per page" value={params.limit} onChange={(e) => go({ limit: e.target.value })}>
                {['50', '100', '200'].map((n) => <option key={n} value={n}>{n} per page</option>)}
              </select>
              <Button size="sm" icon="chevronLeft" disabled={page.offset === 0} onClick={() => go({ offset: String(Math.max(0, page.offset - page.limit)) })}>Previous</Button>
              <Button size="sm" disabled={to >= page.total} onClick={() => go({ offset: String(page.offset + page.limit) })}>Next<Icon name="chevronRight" /></Button>
            </div>
          </div>
        )}
      </section>

      {creating && fields && (
        <Dialog side title={`New ${o.singular.toLowerCase()}`} onClose={() => setCreating(false)}>
          <RecordForm
            fields={fields} mode="create" isAdmin={admin}
            initial={{ ownerId: me?.id ?? null, ...(o.key === 'deal' ? { pipelineId: lk?.pipelines[0]?.id ?? null, currency: 'INR' } : {}), ...(o.key === 'lead' ? { status: 'new' } : {}) }}
            extra={o.key === 'deal' ? (
              <>
                <label className="field"><span>School branch</span><RefPicker objectKey="school_branch" value={dealLinks.branchId} onChange={(id) => setDealLinks((p) => ({ ...p, branchId: id }))} /></label>
                <label className="field"><span>Contact</span><RefPicker objectKey="contact" value={dealLinks.contactId} onChange={(id) => setDealLinks((p) => ({ ...p, contactId: id }))} /></label>
              </>
            ) : undefined}
            onCancel={() => setCreating(false)}
            onSubmit={async (values) => {
              if (o.key === 'contact' || o.key === 'school_branch' || o.key === 'school_group') {
                const dups = await api<{ id: string; title: string }[]>('POST', `/records/${slug}/duplicates`, values);
                if (dups.length && !(await confirm({ title: 'This may already exist', body: <>Similar {o.plural.toLowerCase()}: <strong>{dups.map((d) => d.title).join(', ')}</strong>. Create a new one anyway?</>, confirm: 'Create anyway' }))) return;
                if (dups.length) values = { ...values, allowDuplicate: true };
              }
              const body = o.key === 'deal' ? { ...values, branchId: dealLinks.branchId ?? undefined, contactIds: dealLinks.contactId ? [dealLinks.contactId] : [] } : values;
              const r = await api<{ id: string }>('POST', `/records/${slug}`, body);
              toast(`${o.singular} created.`);
              router.push(`/records/${slug}/${r.id}`);
            }}
          />
        </Dialog>
      )}
    </>
  );
}

/** One record as a card: title, its main facts, status, owner and last change. */
function RecordCard({ o, slug, row, refs, canBulk, selected, allMatching, onToggle, compact }:
  { o: ObjectUi; slug: string; row: Row; refs: Refs; canBulk: boolean; selected: Set<string>; allMatching: boolean; onToggle: (id: string) => void; compact?: boolean }) {
  const title = o.title(row) || 'Untitled';
  const status = o.columns.find((c) => c.kind === 'status');
  const owner = refs.users?.[String(row.ownerId ?? '')] ?? '';
  const stamp = o.columns.find((c) => c.kind === 'datetime');
  const facts = o.columns.slice(1).filter((c: Column) => !['status', 'user', 'datetime'].includes(c.kind ?? '')).slice(0, compact ? 2 : 3);
  const on = allMatching || selected.has(row.id);
  return (
    <article className={`record-card${on ? ' selected' : ''}`}>
      <div className="record-card-head">
        {canBulk && <input type="checkbox" aria-label={`Select ${title}`} checked={on} disabled={allMatching} onChange={() => onToggle(row.id)} />}
        <Link className="record-card-title" href={`/records/${slug}/${row.id}`}>{title}</Link>
        {status && !compact && <Badge tone={toneFor(String(row.status))}>{cell(o, status, row, refs)}</Badge>}
      </div>
      <dl className="record-card-facts">
        {facts.map((c) => { const v = cell(o, c, row, refs); return <div key={c.key}><dt>{c.label}</dt><dd className={v ? undefined : 'muted'}>{v || '—'}</dd></div>; })}
      </dl>
      <div className="record-card-foot">
        {owner ? <span className="owner"><span className="avatar avatar-sm" aria-hidden>{initials(owner)}</span>{owner}</span> : <span className="muted">No owner</span>}
        {stamp && <span className="muted">{cell(o, stamp, row, refs)}</span>}
      </div>
    </article>
  );
}

function SkeletonCards({ n = 9 }: { n?: number }) {
  return <>{Array.from({ length: n }, (_, i) => (
    <div key={i} className="record-card" aria-hidden>
      <Skeleton width={`${55 + ((i * 13) % 35)}%`} height={16} />
      <div className="stack-sm"><Skeleton width="80%" height={12} /><Skeleton width="65%" height={12} /><Skeleton width="72%" height={12} /></div>
      <div className="record-card-foot"><Skeleton width={110} height={20} /><Skeleton width={70} height={12} /></div>
    </div>
  ))}</>;
}
