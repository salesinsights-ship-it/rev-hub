'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RecordForm } from '@/components/record-form';
import { RefPicker } from '@/components/ref-picker';
import { BulkBar, ViewsMenu } from '@/components/table-tools';
import { isAdminRole, useFields, useLookups, useMe } from '@/components/lookups';
import { api, qs } from '@/lib/client';
import { bySlug, cell, LEAD_STATUS, type Refs, type Row } from '@/lib/objects';

interface Page { rows: Row[]; total: number; limit: number; offset: number; refs: Refs }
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
  const [notice, setNotice] = useState('');

  const params: Record<string, string> = {
    q: sp.get('q') ?? '', limit: sp.get('limit') ?? '50', offset: sp.get('offset') ?? '0', sort: sp.get('sort') ?? '', dir: sp.get('dir') ?? '',
    deleted: sp.get('deleted') ?? '', ...Object.fromEntries(o.filters.map((f) => [f, sp.get(f) ?? ''])),
  };
  const key = qs(params);
  const go = useCallback((changes: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k); }
    if (!('offset' in changes)) next.delete('offset');
    router.replace(`/records/${slug}?${next.toString()}`);
  }, [router, slug, sp]);

  useEffect(() => {
    setError('');
    setSelected(new Set()); setAllMatching(false);
    api<Page>('GET', `/records/${slug}?${key}`).then(setPage).catch((e) => { setPage(null); setError(e.message); });
  }, [slug, key]);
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
  const target = allMatching ? { q: params.q || undefined, filters: Object.fromEntries(o.filters.map((f) => [f, params[f] || undefined])) } : { ids: [...selected] };
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pageIds = page?.rows.map((r) => r.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));

  return (
    <>
      <div className="row-between">
        <h1>{binView ? `Recycle bin: ${o.plural.toLowerCase()}` : o.plural}</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {o.key === 'deal' && <Link className="btn" href="/deals/board">Board view</Link>}
          {canExport && !binView && <a className="btn" href={`/api/records/${slug}/export?${qs({ ...filterNow, ids: selected.size && !allMatching ? [...selected].join(',') : undefined })}`} download>Export{selected.size && !allMatching ? ` ${selected.size}` : ''}</a>}
          {canExport && !binView && <Link className="btn" href={`/import?type=${slug}`}>Import</Link>}
          {admin && <button className="btn" onClick={() => go({ deleted: binView ? null : '1' })}>{binView ? 'Back to list' : 'Recycle bin'}</button>}
          {!binView && me?.role !== 'Read Only' && me?.role !== 'Manager' && <button className="btn btn-primary" onClick={() => setCreating(true)}>New {o.singular.toLowerCase()}</button>}
        </div>
      </div>

      <div className="toolbar">
        {!binView && <ViewsMenu slug={slug} canShare={role !== 'Read Only'} current={{ filter: filterNow, sort: params.sort ? { key: params.sort, dir: params.dir === 'desc' ? 'desc' : 'asc' } : null }}
          onApply={(v) => { const reset = Object.fromEntries(['q', 'sort', 'dir', ...o.filters].map((k) => [k, null])); setQ(v?.filter.q ?? ''); go({ ...reset, ...(v ? { ...v.filter, sort: v.sort?.key ?? null, dir: v.sort?.dir ?? null } : {}) }); }} />}
        <input className="input" type="search" aria-label={`Search ${o.plural.toLowerCase()}`} placeholder={`Search ${o.plural.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} />
        <select className="input" aria-label="Owner" value={params.ownerId} onChange={(e) => go({ ownerId: e.target.value })} style={{ maxWidth: 200 }}>
          <option value="">Any owner</option>
          {me && <option value={me.id}>Me</option>}
          {lk?.users.filter((u) => u.id !== me?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          <option value="none">No owner</option>
        </select>
        {o.filters.filter((f) => f !== 'ownerId').map((f) => {
          const def = fields?.find((x) => x.name === f);
          if (f === 'pipelineId') return <select key={f} className="input" aria-label="Pipeline" value={params.pipelineId} onChange={(e) => go({ pipelineId: e.target.value })} style={{ maxWidth: 180 }}><option value="">Any pipeline</option>{lk?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
          if (f === 'productId') return <select key={f} className="input" aria-label="Product" value={params.productId} onChange={(e) => go({ productId: e.target.value })} style={{ maxWidth: 180 }}><option value="">Any product</option>{lk?.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
          if (def?.values) return <select key={f} className="input" aria-label={def.label} value={params[f]} onChange={(e) => go({ [f]: e.target.value })} style={{ maxWidth: 200 }}><option value="">Any {def.label.toLowerCase()}</option>{def.values.map((x) => <option key={x} value={x}>{LEAD_STATUS[x] ?? x}</option>)}</select>;
          return <input key={f} className="input" aria-label={def?.label ?? f} placeholder={def?.label ?? f} defaultValue={params[f]} onBlur={(e) => go({ [f]: e.target.value })} style={{ maxWidth: 160 }} />;
        })}
      </div>

      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      {canBulk && fields && page && (selected.size > 0 || allMatching) && (
        <BulkBar slug={slug} fields={fields} count={selected.size} total={page.total} allMatching={allMatching} onAllMatching={() => setAllMatching(true)}
          target={target} canDelete={admin || role === 'Sales Manager'} onClear={() => { setSelected(new Set()); setAllMatching(false); }}
          onDone={(m) => { setNotice(m); setSelected(new Set()); setAllMatching(false); reload(); }} />
      )}
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>{canBulk && <th style={{ width: 40 }}><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={() => setSelected(allOnPage ? new Set() : new Set(pageIds))} /></th>}{o.columns.map((c) => {
              const s = SORTABLE[c.key] ?? c.key;
              const active = s && params.sort === s;
              return <th key={c.key} aria-sort={active ? (params.dir === 'desc' ? 'descending' : 'ascending') : undefined}>{s ? <button className="th-btn" onClick={() => sortBy(c.key)}>{c.label}{active ? (params.dir === 'desc' ? ' ↓' : ' ↑') : ''}</button> : c.label}</th>;
            })}{binView && <th />}</tr>
          </thead>
          <tbody>
            {page?.rows.map((r) => (
              <tr key={r.id} className={selected.has(r.id) || allMatching ? 'selected' : undefined}>
                {canBulk && <td><input type="checkbox" aria-label={`Select ${o.title(r)}`} checked={allMatching || selected.has(r.id)} disabled={allMatching} onChange={() => toggle(r.id)} /></td>}
                {o.columns.map((c, i) => (
                  <td key={c.key}>{i === 0 && !binView ? <Link href={`/records/${slug}/${r.id}`}>{cell(o, c, r, page.refs) || 'Untitled'}</Link> : c.kind === 'status' ? <span className={`pill status-${r.status}`}>{cell(o, c, r, page.refs)}</span> : cell(o, c, r, page.refs)}</td>
                ))}
                {binView && <td><button className="btn" onClick={async () => { await api('POST', `/records/${slug}/${r.id}/restore`); go({}); setPage((p) => p && { ...p, rows: p.rows.filter((x) => x.id !== r.id), total: p.total - 1 }); }}>Restore</button></td>}
              </tr>
            ))}
            {page && page.rows.length === 0 && <tr><td colSpan={o.columns.length + 1} className="muted">{params.q ? 'Nothing matches your search.' : binView ? 'The recycle bin is empty.' : `No ${o.plural.toLowerCase()} yet.`}</td></tr>}
            {!page && !error && <tr><td colSpan={o.columns.length + 1} className="muted">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {page && page.total > 0 && (
        <div className="row-between">
          <span className="muted">{from.toLocaleString('en-IN')}–{to.toLocaleString('en-IN')} of {page.total.toLocaleString('en-IN')}</span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <select className="input" aria-label="Rows per page" value={params.limit} onChange={(e) => go({ limit: e.target.value })} style={{ width: 'auto' }}>
              {['50', '100', '200'].map((n) => <option key={n} value={n}>{n} rows</option>)}
            </select>
            <button className="btn" disabled={page.offset === 0} onClick={() => go({ offset: String(Math.max(0, page.offset - page.limit)) })}>Previous</button>
            <button className="btn" disabled={to >= page.total} onClick={() => go({ offset: String(page.offset + page.limit) })}>Next</button>
          </div>
        </div>
      )}

      {creating && fields && (
        <div className="drawer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setCreating(false); }}>
          <aside className="drawer" role="dialog" aria-modal="true" aria-label={`New ${o.singular.toLowerCase()}`}>
            <h2>New {o.singular.toLowerCase()}</h2>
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
                  if (dups.length && !window.confirm(`This may already exist: ${dups.map((d) => d.title).join(', ')}. Create anyway?`)) return;
                }
                const body = o.key === 'deal' ? { ...values, branchId: dealLinks.branchId ?? undefined, contactIds: dealLinks.contactId ? [dealLinks.contactId] : [] } : values;
                const r = await api<{ id: string }>('POST', `/records/${slug}`, body);
                router.push(`/records/${slug}/${r.id}`);
              }}
            />
          </aside>
        </div>
      )}
    </>
  );
}
