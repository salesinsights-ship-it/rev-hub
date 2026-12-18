'use client';
import { hue } from '@/lib/hue';
import { ColoredSelect } from '@/components/colored-select';
import type React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { OBJECT_ICON } from '@/components/command-palette';
import { Icon } from '@/components/icons';
import { ContactChannels, useEmailRefresh } from '@/components/outreach';
import { InlineCell } from '@/components/inline-cell';
import { Alert, Badge, Button, ButtonLink, Dialog, EmptyState, PageHeader, Skeleton, SkeletonRows, toneFor, useFeedback } from '@/components/ui';
import { RecordForm } from '@/components/record-form';
import { RefPicker } from '@/components/ref-picker';
import { BulkBar, ViewsMenu, type SavedView } from '@/components/table-tools';
import { SendEmailButton } from '@/components/send-email-button';
import { ColumnsMenu, CustomFilters, customCell, saveColumns, savedColumns, type ColumnChoice } from '@/components/custom-fields';
import {
  AdvancedFilterBuilder, FilterSummaryChips, QuickFilterStrip, countFilterConditions, decodeAdvancedFilter,
  encodeAdvancedFilter, type FilterGroup,
} from '@/components/advanced-filter-builder';
import { isCustom, valueOf } from '@/lib/custom';
import { isAdminRole, useFields, useFilterFields, useLookups, useMe, type Field } from '@/components/lookups';
import { api, downloadCsv, qs } from '@/lib/client';
import { bySlug, cell, LEAD_STATUS, type Column, type ObjectUi, type Refs, type Row } from '@/lib/objects';

interface Page { rows: Row[]; total: number; limit: number; offset: number; refs: Refs; canEdit?: Record<string, boolean> }
type View = 'table' | 'cards' | 'board';
const VIEW_LABEL: Record<View, string> = { table: 'Table', cards: 'Cards', board: 'Board' };
const VIEW_ICON = { table: 'table', cards: 'grid', board: 'board' } as const;
const viewsFor = (key: string): View[] => (key === 'lead' ? ['table', 'cards', 'board'] : ['table', 'cards']);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
const SORTABLE: Record<string, string> = {
  name: '', emailDisposition: '', updatedAt: 'updatedAt', createdAt: 'createdAt', amount: 'amount', closeDate: 'closeDate',
  city: 'city', state: 'state', email: 'email', designation: 'designation', status: 'status', branchCount: '',
  firstName: 'firstName', lastName: 'lastName', lifecycleStage: 'lifecycleStage', leadStatus: 'leadStatus',
  schoolName: 'schoolName', title: 'title',
};

interface PendingExtra { row: Row; key: string; value: unknown; message: string }

export function RecordTable({ slug }: { slug: string }) {
  const o = bySlug(slug)!;
  const router = useRouter();
  const sp = useSearchParams();
  const me = useMe();
  const lk = useLookups();
  const fields = useFields(slug);
  const filterFields = useFilterFields(slug);
  const [dense, setDense] = useState(false);
  useEffect(() => {
    try { setDense(localStorage.getItem('rev.dense') === 'true'); } catch { /* private browsing */ }
  }, []);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [dealLinks, setDealLinks] = useState<{ branchId: string | null; contactId: string | null }>({ branchId: null, contactId: null });
  const [q, setQ] = useState(sp.get('q') ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [pendingExtra, setPendingExtra] = useState<PendingExtra | null>(null);
  const defaultAppliedRef = useRef<string>('');
  const reqSeqRef = useRef(0);
  const { toast, confirm } = useFeedback();

  const views = viewsFor(o.key);
  const [savedView, setSavedView] = useState<View>('table');
  useEffect(() => { try { const v = localStorage.getItem(`crm.view.${slug}`) as View | null; if (v && views.includes(v)) setSavedView(v); } catch { /* storage off */ } }, [slug]);
  const urlView = sp.get('view') as View | null;
  const binView0 = sp.get('deleted') === '1';
  const view: View = binView0 ? 'table' : urlView && views.includes(urlView) ? urlView : savedView;

  const afRaw = sp.get('af') ?? '';
  const advFilter = decodeAdvancedFilter(afRaw);
  const activeViewId = sp.get('viewId') ?? null;

  const params: Record<string, string> = {
    q: sp.get('q') ?? '', limit: sp.get('limit') ?? (view === 'board' ? '200' : '50'), offset: sp.get('offset') ?? '0', sort: sp.get('sort') ?? '', dir: sp.get('dir') ?? '',
    deleted: sp.get('deleted') ?? '', af: afRaw, ...Object.fromEntries(o.filters.map((f) => [f, sp.get(f) ?? ''])),
    ...Object.fromEntries([...sp.entries()].filter(([k]) => isCustom(k))),
  };
  const customKeys = Object.keys(params).filter(isCustom);
  const filterKeys = [...o.filters, ...customKeys, 'af'];

  // Phase 2: per-user persisted column visibility & order (server-backed with local cache fallback).
  const [userCols, setUserCols] = useState<string[] | null>(null);
  const columnQueue = useRef(Promise.resolve());
  const columnRevision = useRef(0);
  const confirmedColumns = useRef<string[] | null>(null);
  useEffect(() => {
    const revision = ++columnRevision.current;
    const local = savedColumns(slug);
    confirmedColumns.current = local.length ? local : null;
    setUserCols(local.length ? local : null);
    columnQueue.current.then(() => api<{ columns: string[] | null }>('GET', `/records/${slug}/columns`))
      .then((res) => {
        if (columnRevision.current !== revision) return;
        confirmedColumns.current = res.columns;
        setUserCols(res.columns);
        saveColumns(slug, res.columns ?? []);
      })
      .catch(() => { /* keep local */ });
    return () => { columnRevision.current++; };
  }, [slug]);

  const builtinColumns: Column[] = [...o.columns, ...(o.extraColumns ?? [])];
  const customFieldList = (fields ?? []).filter((f) => f.custom);
  const availableChoices: ColumnChoice[] = [
    ...builtinColumns.map((c) => ({ key: c.key, label: c.label })),
    ...customFieldList.map((f) => ({ key: f.name, label: f.label, custom: true })),
  ];
  const availableKeys = new Set(availableChoices.map((c) => c.key));
  const defaultKeys = o.columns.map((c) => c.key);
  const resolvedUserCols = userCols?.filter((k) => availableKeys.has(k)) ?? [];
  const visibleColKeys = resolvedUserCols.length > 0 ? resolvedUserCols : defaultKeys;
  const isCustomSet = resolvedUserCols.length > 0;

  const setCols = (next: string[] | null, notice?: string) => {
    const revision = ++columnRevision.current;
    setUserCols(next);
    columnQueue.current = columnQueue.current.then(async () => {
      try {
        const path = `/records/${slug}/columns`;
        const saved = next ? (await api<{ columns: string[] }>('PUT', path, { columns: next })).columns : null;
        if (!next) await api('DELETE', path);
        saveColumns(slug, saved ?? []);
        if (columnRevision.current !== revision) return;
        confirmedColumns.current = saved;
        setUserCols(saved);
        if (notice) toast(notice, 'success');
      } catch (e) {
        if (columnRevision.current !== revision) return;
        const previous = savedColumns(slug);
        setUserCols(previous.length ? previous : confirmedColumns.current);
        toast((e as Error).message, 'danger');
      }
    });
  };
  // Lead board: drag a card to another status. Shown at once, saved as a normal update, put back if saving fails.
  const [leadDrag, setLeadDrag] = useState<{ id: string; status: string; title: string } | null>(null);
  const [leadOver, setLeadOver] = useState('');
  const [justMovedLead, setJustMovedLead] = useState('');
  const moveLead = async (card: { id: string; status: string; title: string }, status: string, label: string) => {
    const before = page;
    setPage((p) => p && { ...p, rows: p.rows.map((x) => (x.id === card.id ? { ...x, status } : x)) });
    setJustMovedLead(card.id);
    try {
      await api('PATCH', `/records/${slug}/${card.id}`, { status });
      toast(`“${card.title || o.singular}” marked ${label.toLowerCase()}.`, 'success');
    } catch (e) {
      setPage(before);
      toast(`Not moved: ${(e as Error).message}`, 'danger');
    } finally { setTimeout(() => setJustMovedLead((x) => (x === card.id ? '' : x)), 900); }
  };

  // Column headers can be dragged onto each other to reorder; the order is saved to your account (as in Columns).
  const [headDrag, setHeadDrag] = useState<string | null>(null);
  const [headOver, setHeadOver] = useState<string | null>(null);
  const headDnd = (k: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', k); setHeadDrag(k); },
    onDragOver: (e: React.DragEvent) => { if (headDrag && headDrag !== k) { e.preventDefault(); setHeadOver(k); } },
    onDragLeave: () => setHeadOver((o) => (o === k ? null : o)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      if (headDrag && headDrag !== k) {
        const next = visibleColKeys.filter((x) => x !== headDrag);
        next.splice(next.indexOf(k), 0, headDrag);
        setCols(next, 'Column order saved.');
      }
      setHeadDrag(null); setHeadOver(null);
    },
    onDragEnd: () => { setHeadDrag(null); setHeadOver(null); },
    'data-drag': headDrag === k ? 'source' : headOver === k ? 'over' : undefined,
  });
  const resetCols = () => setCols(null, 'Columns reset to default.');

  const builtinByKey = new Map(builtinColumns.map((c) => [c.key, c]));
  const customByName = new Map(customFieldList.map((f) => [f.name, f]));

  const key = qs(params);
  const go = useCallback((changes: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k); }
    if (!('offset' in changes)) next.delete('offset');
    router.replace(`/records/${slug}?${next.toString()}`);
  }, [router, slug, sp]);

  const fetchRecords = useCallback((signal?: AbortSignal) => {
    const seq = ++reqSeqRef.current;
    const flatFilters = Object.fromEntries([...o.filters, ...customKeys].map((f) => [f, params[f] || undefined]));
    const req = afRaw.length > 1400
      ? api<Page>('POST', `/records/${slug}/query`, {
          q: params.q || undefined,
          limit: Number(params.limit) || 50,
          offset: Number(params.offset) || 0,
          sort: params.sort || undefined,
          dir: params.dir === 'asc' ? 'asc' : 'desc',
          deleted: params.deleted === '1',
          filters: flatFilters,
          advancedFilter: advFilter ?? undefined,
        }, undefined, signal)
      : api<Page>('GET', `/records/${slug}?${key}`, undefined, undefined, signal);
    return req.then((res) => { if (seq === reqSeqRef.current) setPage(res); });
  }, [slug, key, afRaw]);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setError(''); setPage(null);
    setSelected(new Set()); setAllMatching(false);
    fetchRecords(ctrl.signal).catch((e) => {
      if ((e as Error).name === 'AbortError') return;
      setPage(null); setError((e as Error).message);
    });
    return () => ctrl.abort();
  }, [fetchRecords, attempt]);
  useEmailRefresh(o.key === 'contact' && !!page, !!page?.rows.some(r => r.emailDisposition === 'Queued' || r.emailDisposition === 'Sending'), fetchRecords);
  const reload = () => fetchRecords();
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
  const filterNow = Object.fromEntries(Object.entries(params).filter(([k, v]) => v && !['limit', 'offset', 'sort', 'dir', 'deleted', 'af'].includes(k)));
  const savedFilterNow: Record<string, unknown> = { ...filterNow, ...(advFilter && countFilterConditions(advFilter) > 0 ? { __advanced: advFilter } : {}) };
  const target = allMatching
    ? {
        q: params.q || undefined,
        filters: Object.fromEntries([...o.filters, ...customKeys].map((f) => [f, params[f] || undefined])),
        advancedFilter: advFilter ?? undefined,
      }
    : { ids: [...selected] };
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pageIds = page?.rows.map((r) => r.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const canCreate = !binView && !!me && me.role !== 'Read Only' && me.role !== 'Manager';
  const filtersOn = Object.keys(filterNow).length > 0 || countFilterConditions(advFilter) > 0;
  const applySavedView = useCallback((v: SavedView | null) => {
    const reset = Object.fromEntries(['q', 'sort', 'dir', 'viewId', ...filterKeys].map((k) => [k, null]));
    if (!v) {
      setQ('');
      go(reset);
      return;
    }
    if (v.columns?.length) setCols(v.columns);
    const rawFilter = (v.filter ?? {}) as Record<string, unknown>;
    const flat: Record<string, string | null> = {};
    for (const [fk, fv] of Object.entries(rawFilter)) {
      if (fk === '__advanced') continue;
      if (fv !== undefined && fv !== null && fv !== '') flat[fk] = String(fv);
    }
    const adv = encodeAdvancedFilter(rawFilter.__advanced as FilterGroup | undefined);
    setQ(flat.q ?? '');
    go({
      ...reset,
      ...flat,
      ...(adv ? { af: adv } : {}),
      viewId: v.id,
      sort: v.sort?.key ?? null,
      dir: v.sort?.dir ?? null,
    });
  }, [go, filterKeys.join(',')]);
  const chooseView = (v: View) => { try { localStorage.setItem(`crm.view.${slug}`, v); } catch { /* storage off */ } setSavedView(v); go({ view: v === 'table' ? null : v, limit: null }); };
  const cardProps = { o, slug, canBulk, selected, allMatching, onToggle: toggle, extraCustom: customFieldList.filter((f) => visibleColKeys.includes(f.name)) };
  const colCount = visibleColKeys.length + (canBulk ? 1 : 0) + (binView ? 1 : 0);

  useEffect(() => { if (sp.get('new') === '1' && canCreate) { setCreating(true); go({ new: null }); } }, [sp, canCreate, go]);
  useEffect(() => {
    const open = () => { if (canCreate) setCreating(true); };
    window.addEventListener('crm:new', open);
    return () => window.removeEventListener('crm:new', open);
  }, [canCreate]);

  const [exporting, setExporting] = useState<string | null>(null);
  async function exportNow() {
    setExporting('Exporting…');
    try {
      const rows = await downloadCsv(`/records/${slug}/export?${qs({
        ...filterNow,
        af: afRaw || undefined,
        ids: selected.size && !allMatching ? [...selected].join(',') : undefined,
        columns: isCustomSet ? visibleColKeys.join(',') : undefined,
      })}`,
        (done, total) => setExporting(total > 4000 ? `Exporting ${done.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')}…` : 'Exporting…'));
      toast(`Exported ${rows.toLocaleString('en-IN')} ${rows === 1 ? o.singular.toLowerCase() : o.plural.toLowerCase()}.`);
    } catch (e) {
      toast((e as Error).message, 'danger');
    } finally {
      setExporting(null);
    }
  }

  const patchRowInPlace = (rowId: string, patch: Record<string, unknown>, updatedAt?: string, newRefs?: Partial<Refs>) => {
    setPage((prev) => {
      if (!prev) return prev;
      const mergedRefs = newRefs ? { ...prev.refs } : prev.refs;
      if (newRefs) {
        for (const [k, v] of Object.entries(newRefs)) {
          if (v) mergedRefs[k] = { ...(mergedRefs[k] ?? {}), ...v };
        }
      }
      return {
        ...prev,
        refs: mergedRefs,
        rows: prev.rows.map((x) => (x.id === rowId ? { ...x, ...patch, ...(updatedAt ? { updatedAt } : {}) } : x)),
      };
    });
  };

  return (
    <>
      <PageHeader
        title={binView ? `Recycle bin: ${o.plural.toLowerCase()}` : o.plural}
        description={binView ? 'Deleted records stay here for 90 days. Restore puts a record back with its history.' : undefined}
        actions={<>
          {o.key === 'deal' && !binView && <ButtonLink href="/deals/board" icon="board">Board</ButtonLink>}
          {o.key === 'deal' && !binView && <ButtonLink href="/deals/forecast" icon="deal">Forecast</ButtonLink>}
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
          extra={o.key === 'contact' && <SendEmailButton target={target} />} />
      )}

      <section className="card card-flush" aria-label={`${o.plural} table`}>
        <div className="filter-bar">
          <input className="input input-search" type="search" data-page-search aria-label={`Search ${o.plural.toLowerCase()}`} placeholder={`Search ${o.plural.toLowerCase()}  ( / )`} value={q} onChange={(e) => setQ(e.target.value)} />
          {!binView && (
            <ViewsMenu
              slug={slug}
              canShare={role !== 'Read Only'}
              activeViewId={activeViewId}
              current={{ filter: savedFilterNow, sort: params.sort ? { key: params.sort, dir: params.dir === 'desc' ? 'desc' : 'asc' } : null, columns: visibleColKeys }}
              onLoaded={(loadedViews) => {
                if (defaultAppliedRef.current === slug) return;
                defaultAppliedRef.current = slug;
                if ([...sp.keys()].length === 0) {
                  const defView = loadedViews.find((v) => v.isDefault);
                  if (defView) applySavedView(defView);
                }
              }}
              onApply={(v) => {
                applySavedView(v);
                toast(v ? `Showing “${v.name}”.` : 'Showing all records.', 'info');
              }}
            />
          )}
          <ColoredSelect className="input" aria-label="Owner" value={params.ownerId} onChange={(e) => go({ ownerId: e.target.value })}>
            <option value="">Any owner</option>
            {me && <option value={me.id}>Me</option>}
            {lk?.users.filter((u) => u.id !== me?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            <option value="none">No owner</option>
          </ColoredSelect>
          {fields && o.filters.filter((f) => f !== 'ownerId').map((f) => {
            const def = fields?.find((x) => x.name === f);
            if (f === 'pipelineId') return <ColoredSelect key={f} className="input" aria-label="Pipeline" value={params.pipelineId} onChange={(e) => go({ pipelineId: e.target.value })}><option value="">Any pipeline</option>{lk?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</ColoredSelect>;
            if (f === 'productId') return <ColoredSelect key={f} className="input" aria-label="Product" value={params.productId} onChange={(e) => go({ productId: e.target.value })}><option value="">Any product</option>{lk?.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</ColoredSelect>;
            const choiceList = def?.values ?? def?.suggestions;
            if (choiceList?.length) return <ColoredSelect key={f} className="input" aria-label={def?.label ?? f} value={params[f]} onChange={(e) => go({ [f]: e.target.value })}><option value="">Any {(def?.label ?? f).toLowerCase()}</option>{choiceList.map((x) => <option key={x} value={x}>{LEAD_STATUS[x] ?? x}</option>)}</ColoredSelect>;
            return <input key={`${f}:${params[f]}`} className="input" aria-label={def?.label ?? f} placeholder={def?.label ?? f} defaultValue={params[f]} onBlur={(e) => go({ [f]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') go({ [f]: e.currentTarget.value }); }} />;
          })}
          {fields && <CustomFilters fields={fields} values={params} onChange={(k, v) => go({ [k]: v })} />}
          <div className={o.key === 'contact' ? 'contact-table-tools' : 'record-table-tools'}>
            {filterFields && !binView && (
              <AdvancedFilterBuilder
                title={`Filter ${o.plural.toLowerCase()}`}
                fields={filterFields}
                value={advFilter}
                onApply={(next) => go({ af: encodeAdvancedFilter(next) || null })}
              />
            )}
            {fields && view === 'table' && !binView && (
              <ColumnsMenu
                slug={slug}
                singular={o.singular}
                available={availableChoices}
                visible={visibleColKeys}
                isCustomSet={isCustomSet}
                isAdmin={admin}
                onChange={setCols}
                onReset={resetCols}
                onFieldAdded={(name) => setCols([...visibleColKeys, name])}
              />
            )}
            {view === 'table' && <button type="button" className="btn btn-sm density-control" aria-pressed={dense} onClick={() => {
              setDense(!dense);
              try { localStorage.setItem('rev.dense', String(!dense)); } catch { /* private browsing */ }
            }}><Icon name="table" size={14} /> Compact</button>}
            {!binView && <div className="segmented view-switch" role="group" aria-label="Show as">
              {views.map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => chooseView(v)} title={`Show as ${VIEW_LABEL[v].toLowerCase()}`}><Icon name={VIEW_ICON[v]} size={14} /><span>{VIEW_LABEL[v]}</span></button>)}
            </div>}
            {page && <span className="small muted">{page.total.toLocaleString('en-IN')} matching</span>}
            {filtersOn && <button className="link-btn chip-clear" onClick={() => { setQ(''); go(Object.fromEntries(['q', 'viewId', ...filterKeys].map((k) => [k, null]))); }}>Clear filters</button>}
          </div>
        </div>
        {!binView && (
          <QuickFilterStrip
            moduleKey={o.key}
            value={advFilter}
            onChange={(next) => go({ af: encodeAdvancedFilter(next) || null })}
          />
        )}
        {filterFields && !binView && (
          <FilterSummaryChips
            fields={filterFields}
            value={advFilter}
            onChange={(next) => go({ af: encodeAdvancedFilter(next) || null })}
          />
        )}

        {error ? (
          <div className="pad"><Alert onRetry={() => setAttempt((n) => n + 1)}>Could not load {o.plural.toLowerCase()}: {error}</Alert></div>
        ) : page && page.rows.length === 0 ? (
          <EmptyState icon={OBJECT_ICON[o.key]} title={filtersOn ? 'Nothing matches' : binView ? 'The recycle bin is empty' : `No ${o.plural.toLowerCase()} yet`}
            action={filtersOn ? <Button size="sm" onClick={() => { setQ(''); go(Object.fromEntries(['q', 'viewId', ...filterKeys].map((k) => [k, null]))); }}>Reset filters</Button>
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
              const dropOk = !!leadDrag && leadDrag.status !== status && status !== 'disqualified';
              return (
                <section key={status} data-hue={hue(label)} className={`lane${leadOver === status && dropOk ? ' drop' : ''}${leadDrag ? ' armed' : ''}${leadDrag && status === 'disqualified' ? ' no-drop' : ''}`} aria-label={label}
                  onDragOver={(e) => { if (dropOk) { e.preventDefault(); setLeadOver(status); } }}
                  onDragLeave={() => setLeadOver((o) => (o === status ? '' : o))}
                  onDrop={(e) => { e.preventDefault(); if (leadDrag && dropOk) moveLead(leadDrag, status, label); setLeadDrag(null); setLeadOver(''); }}>
                  <header><span className="lane-name"><Badge tone={toneFor(status)}>{label}</Badge><span className="lane-count">{page ? rows.length : '…'}</span></span>
                    {leadDrag && status === 'disqualified' && <span className="lane-sum">Open the lead to disqualify it with a reason</span>}</header>
                  {!page && <><Skeleton height={92} /><Skeleton height={92} /></>}
                  {leadOver === status && dropOk && <div className="drop-slot" aria-hidden>Drop to mark {label.toLowerCase()}</div>}
                  {page && rows.length === 0 && !(leadOver === status && dropOk) && <div className="lane-empty">None on this page</div>}
                  {page && rows.map((r) => {
                    const editable = !binView && (page.canEdit ? !!page.canEdit[r.id] : canBulk) && r.status !== 'disqualified';
                    return (
                      <div key={r.id} className={`drag-wrap${leadDrag?.id === r.id ? ' dragging' : ''}${justMovedLead === r.id ? ' moved' : ''}`} draggable={editable}
                        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.id); setLeadDrag({ id: r.id, status: String(r.status), title: o.title(r) }); }}
                        onDragEnd={() => { setLeadDrag(null); setLeadOver(''); }}>
                        <RecordCard row={r} refs={page.refs} {...cardProps} compact />
                      </div>
                    );
                  })}
                </section>
              );
            })}
          </div>
        ) : (
          <div className="table-wrap records-grid" data-dense={dense} tabIndex={0} aria-label={`${o.plural} table, scroll horizontally to see all columns`}>
            <table>
              <thead>
                <tr>
                  {canBulk && <th className="check"><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={() => setSelected(allOnPage ? new Set() : new Set(pageIds))} /></th>}
                  {visibleColKeys.map((k) => {
                    const c = builtinByKey.get(k);
                    if (c) {
                      const s = SORTABLE[c.key] ?? c.key;
                      const active = s && params.sort === s;
                      return (
                        <th key={c.key} {...headDnd(c.key)} className={c.kind === 'money' || c.key === 'quantity' || c.key === 'probability' ? 'num' : undefined} aria-sort={active ? (params.dir === 'desc' ? 'descending' : 'ascending') : undefined}>
                          {s ? <button className="th-btn" onClick={() => sortBy(c.key)}>{c.label}{active ? <Icon name="chevronDown" size={12} className={params.dir === 'desc' ? undefined : 'flip'} /> : null}</button> : c.label}
                        </th>
                      );
                    }
                    const f = customByName.get(k);
                    if (!f) return null;
                    const active = params.sort === f.name;
                    return (
                      <th key={f.name} {...headDnd(f.name)} className={f.type === 'number' ? 'num' : undefined} aria-sort={active ? (params.dir === 'desc' ? 'descending' : 'ascending') : undefined}>
                        <button className="th-btn" onClick={() => sortBy(f.name)}>{f.label}{active ? <Icon name="chevronDown" size={12} className={params.dir === 'desc' ? undefined : 'flip'} /> : null}</button>
                      </th>
                    );
                  })}
                  {binView && <th />}
                </tr>
              </thead>
              <tbody>
                {!page && <SkeletonRows cols={colCount} />}
                {page?.rows.map((r) => {
                  const rowEditable = !binView && (page.canEdit ? !!page.canEdit[r.id] : canBulk);
                  return (
                    <tr key={r.id} className={selected.has(r.id) || allMatching ? 'selected' : undefined}>
                      {canBulk && <td className="check"><input type="checkbox" aria-label={`Select ${o.title(r)}`} checked={allMatching || selected.has(r.id)} disabled={allMatching} onChange={() => toggle(r.id)} /></td>}
                      {visibleColKeys.map((k, i) => {
                        const c = builtinByKey.get(k);
                        if (c) {
                          const content = fields ? (
                            <InlineCell
                              o={o}
                              slug={slug}
                              col={c}
                              row={r}
                              refs={page.refs}
                              fields={fields}
                              editable={rowEditable}
                              isPrimary={i === 0 && !binView}
                              onSaved={(patch, updatedAt, newRefs) => patchRowInPlace(r.id, patch, updatedAt, newRefs)}
                              onNeedsExtra={(row, fk, val, msg) => setPendingExtra({ row, key: fk, value: val, message: msg })}
                              onStale={() => reload()}
                            />
                          ) : i === 0 && !binView ? (
                            <Link className="row-title" href={`/records/${slug}/${r.id}`}>{cell(o, c, r, page.refs) || 'Untitled'}</Link>
                          ) : (
                            cell(o, c, r, page.refs) || <span className="muted">—</span>
                          );
                          return (
                            <td key={c.key} className={c.kind === 'money' || c.key === 'quantity' || c.key === 'probability' ? 'num' : undefined}>
                              {i === 0 && o.key === 'contact' && !binView ? (
                                <div className="contact-identity">
                                  {content}
                                  <ContactChannels record={r} showEmail={!visibleColKeys.includes('emailDisposition')} />
                                </div>
                              ) : content}
                            </td>
                          );
                        }
                        const f = customByName.get(k);
                        if (!f) return null;
                        return (
                          <td key={f.name} className={f.type === 'number' ? 'num' : undefined}>
                            <InlineCell
                              o={o}
                              slug={slug}
                              customField={f}
                              row={r}
                              refs={page.refs}
                              fields={fields ?? []}
                              editable={rowEditable}
                              onSaved={(patch, updatedAt) => patchRowInPlace(r.id, patch, updatedAt)}
                              onNeedsExtra={(row, fk, val, msg) => setPendingExtra({ row, key: fk, value: val, message: msg })}
                              onStale={() => reload()}
                            />
                          </td>
                        );
                      })}
                      {binView && <td><Button size="sm" onClick={async () => { try { await api('POST', `/records/${slug}/${r.id}/restore`); setPage((p) => p && { ...p, rows: p.rows.filter((x) => x.id !== r.id), total: p.total - 1 }); toast(`${o.title(r) || o.singular} restored.`); } catch (e) { toast((e as Error).message, 'danger'); } }}>Restore</Button></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {page && page.total > 0 && (
          <div className="table-foot">
            <span>{from.toLocaleString('en-IN')}–{to.toLocaleString('en-IN')} of {page.total.toLocaleString('en-IN')}</span>
            <div className="pager">
              <ColoredSelect className="input compact" aria-label="Rows per page" value={params.limit} onChange={(e) => go({ limit: e.target.value })}>
                {['50', '100', '200'].map((n) => <option key={n} value={n}>{n} per page</option>)}
              </ColoredSelect>
              <Button size="sm" icon="chevronLeft" disabled={page.offset === 0} onClick={() => go({ offset: String(Math.max(0, page.offset - page.limit)) })}>Previous</Button>
              <Button size="sm" disabled={to >= page.total} onClick={() => go({ offset: String(page.offset + page.limit) })}>Next<Icon name="chevronRight" /></Button>
            </div>
          </div>
        )}
      </section>

      {pendingExtra && (
        <ExtraRequirementDialog
          pending={pendingExtra}
          slug={slug}
          onClose={() => setPendingExtra(null)}
          onDone={async () => { setPendingExtra(null); toast('Saved.'); await reload(); }}
        />
      )}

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

function ExtraRequirementDialog({
  pending, slug, onClose, onDone,
}: { pending: PendingExtra; slug: string; onClose: () => void; onDone: () => Promise<void> }) {
  const needsWon = /amount and close date/i.test(pending.message);
  const needsLost = /lost reason/i.test(pending.message);
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState(pending.row.amount != null ? String(pending.row.amount) : '');
  const [closeDate, setCloseDate] = useState(pending.row.closeDate ? String(pending.row.closeDate) : new Date().toISOString().slice(0, 10));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const body: Record<string, unknown> = { [pending.key]: pending.value };
      if (needsWon) { body.amount = Number(amount); body.closeDate = closeDate; }
      else if (needsLost) { body.lostReason = reason; }
      else { body.disqualifyReason = reason; }
      await api('PATCH', `/records/${slug}/${pending.row.id}`, body, pending.row.updatedAt ? { 'if-match': String(pending.row.updatedAt) } : undefined);
      await onDone();
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog title="More information needed" description={pending.message} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {needsWon ? (
          <div className="form-grid">
            <label className="field"><span>Amount<span className="req">*</span></span><input className="input" type="number" min={0} step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></label>
            <label className="field"><span>Close date<span className="req">*</span></span><input className="input" type="date" required value={closeDate} onChange={(e) => setCloseDate(e.target.value)} /></label>
          </div>
        ) : (
          <label className="field">
            <span>{needsLost ? 'Lost reason' : 'Disqualification reason'}<span className="req">*</span></span>
            <input className="input" required maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="Enter reason…" />
          </label>
        )}
        {err && <Alert>{err}</Alert>}
        <div className="form-actions">
          <Button variant="primary" loading={busy}>Save</Button>
          <Button type="button" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** One record as a card: title, its main facts, status, owner and last change. */
function RecordCard({ o, slug, row, refs, canBulk, selected, allMatching, onToggle, compact, extraCustom }:
  { o: ObjectUi; slug: string; row: Row; refs: Refs; canBulk: boolean; selected: Set<string>; allMatching: boolean; onToggle: (id: string) => void; compact?: boolean; extraCustom?: Field[] }) {
  const title = o.title(row) || 'Untitled';
  const status = o.columns.find((c) => c.kind === 'status' || c.kind === 'disposition');
  const owner = refs.users?.[String(row.ownerId ?? '')] ?? '';
  const stamp = o.columns.find((c) => c.kind === 'datetime');
  const facts = o.columns.slice(1).filter((c: Column) => !['status', 'disposition', 'user', 'datetime'].includes(c.kind ?? '')).slice(0, compact ? 2 : 3);
  const on = allMatching || selected.has(row.id);
  const statusVal = status ? cell(o, status, row, refs) : '';
  return (
    <article className={`record-card${on ? ' selected' : ''}`}>
      <div className="record-card-head">
        {canBulk && <input type="checkbox" aria-label={`Select ${title}`} checked={on} disabled={allMatching} onChange={() => onToggle(row.id)} />}
        <Link className="record-card-title" href={`/records/${slug}/${row.id}`}>{title}</Link>
        {status && statusVal && !compact && <Badge tone={toneFor(String(row[status.key]))}>{statusVal}</Badge>}
      </div>
      {o.key === 'contact' && !!row.emailDisposition && <div>Email disposition · {String(row.emailDisposition)}</div>}
      <dl className="record-card-facts">
        {facts.map((c) => { const v = cell(o, c, row, refs); return <div key={c.key}><dt>{c.label}</dt><dd className={v ? undefined : 'muted'}>{v || '—'}</dd></div>; })}
        {!compact && (extraCustom ?? []).slice(0, 2).map((f) => { const v = customCell(f, valueOf(row, f.name)); return <div key={f.name}><dt>{f.label}</dt><dd className={v ? undefined : 'muted'}>{v || '—'}</dd></div>; })}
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
