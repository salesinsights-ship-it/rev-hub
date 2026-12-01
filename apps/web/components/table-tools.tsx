'use client';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/client';
import { LEAD_STATUS } from '@/lib/objects';
import { useLookups, type Field } from './lookups';

const NOT_IN_BULK = new Set(['pipelineId', 'stageId', 'originalSource', 'originalSourceDetail', 'email', 'firstName', 'lastName', 'name', 'schoolName', 'title']);

/** Bar shown when rows are selected: assign owner, change one field, delete. */
export function BulkBar({ slug, fields, count, total, allMatching, onAllMatching, target, onDone, onClear, canDelete }: {
  slug: string; fields: Field[]; count: number; total: number; allMatching: boolean; onAllMatching: () => void;
  target: Record<string, unknown>; onDone: (message: string) => void; onClear: () => void; canDelete: boolean;
}) {
  const lk = useLookups();
  const [field, setField] = useState('ownerId');
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const f = fields.find((x) => x.name === field);
  const n = allMatching ? total : count;
  const run = async (body: Record<string, unknown>, verb: string) => {
    setBusy(true); setError('');
    try { const r = await api<{ affected: number }>('POST', `/records/${slug}/bulk`, { ...target, ...body }); onDone(`${verb} ${r.affected.toLocaleString('en-IN')} record${r.affected === 1 ? '' : 's'}.`); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong'); } finally { setBusy(false); }
  };
  // Linked-record fields need a search box, so bulk edit covers owner and plain fields.
  const editable = fields.filter((x) => !NOT_IN_BULK.has(x.name) && x.type !== 'ref');
  return (
    <div className="bulk-bar" role="region" aria-label="Bulk actions">
      <strong>{n.toLocaleString('en-IN')} selected</strong>
      {!allMatching && count < total && <button className="link-btn" onClick={onAllMatching}>Select all {total.toLocaleString('en-IN')} matching</button>}
      <select className="input compact" aria-label="Field to change" value={field} onChange={(e) => { setField(e.target.value); setValue(''); }}>
        {editable.map((x) => <option key={x.name} value={x.name}>{x.name === 'ownerId' ? 'Owner' : x.label}</option>)}
      </select>
      {f?.type === 'user' ? (
        <select className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)}><option value="">No owner</option>{lk?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      ) : f?.values ? (
        <select className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)}><option value="">— clear —</option>{f.values.map((v) => <option key={v} value={v}>{LEAD_STATUS[v] ?? v}</option>)}</select>
      ) : (
        <input className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)} placeholder="New value (empty clears it)" type={f?.type === 'date' ? 'date' : f?.type === 'int' || f?.type === 'money' ? 'number' : 'text'} />
      )}
      <button className="btn" disabled={busy} onClick={() => run({ action: 'update', changes: { [field]: value || null } }, 'Updated')}>Apply</button>
      {canDelete && <button className="btn" disabled={busy} onClick={() => { if (window.confirm(`Move ${n.toLocaleString('en-IN')} records to the recycle bin?`)) run({ action: 'delete' }, 'Deleted'); }}>Delete</button>}
      <button className="link-btn" onClick={onClear}>Clear selection</button>
      {error && <span role="alert" className="error">{error}</span>}
    </div>
  );
}

export interface SavedView { id: string; name: string; visibility: 'private' | 'team' | 'everyone'; filter: Record<string, string>; sort: { key: string; dir: 'asc' | 'desc' } | null; mine: boolean }

/** Saved views (FR-RC-3): pick one to apply its filters and sort; save the current table as a view. */
export function ViewsMenu({ slug, current, onApply, canShare }: { slug: string; current: { filter: Record<string, string>; sort: { key: string; dir: 'asc' | 'desc' } | null }; onApply: (v: SavedView | null) => void; canShare: boolean }) {
  const [views, setViews] = useState<SavedView[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const load = () => api<SavedView[]>('GET', `/records/${slug}/views`).then(setViews).catch(() => setViews([]));
  useEffect(() => { api<SavedView[]>('GET', `/records/${slug}/views`).then(setViews).catch(() => setViews([])); }, [slug]);
  return (
    <>
      <select className="input" aria-label="Saved view" style={{ maxWidth: 220 }} value="" onChange={(e) => { if (e.target.value === '__save') setSaving(true); else if (e.target.value === '__all') onApply(null); else onApply(views.find((v) => v.id === e.target.value) ?? null); }}>
        <option value="">Views…</option>
        <option value="__all">All records</option>
        {views.map((v) => <option key={v.id} value={v.id}>{v.name}{v.visibility !== 'private' ? ` (${v.visibility === 'team' ? 'team' : 'everyone'})` : ''}</option>)}
        <option value="__save">Save current view…</option>
      </select>
      {saving && (
        <div className="drawer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setSaving(false); }}>
          <aside className="drawer" role="dialog" aria-modal="true" aria-label="Save view">
            <h2>Save this view</h2>
            <p className="muted" style={{ margin: 0 }}>Keeps the current search, filters and sort.</p>
            <form className="form" onSubmit={async (e) => {
              e.preventDefault(); setError('');
              const f = new FormData(e.currentTarget);
              try { await api('POST', `/records/${slug}/views`, { name: f.get('name'), visibility: f.get('visibility') ?? 'private', filter: current.filter, sort: current.sort }); setSaving(false); load(); }
              catch (x) { setError((x as Error).message); }
            }}>
              <label className="field"><span>Name *</span><input className="input" name="name" required /></label>
              <label className="field"><span>Who can use it</span>
                <select className="input" name="visibility" disabled={!canShare}><option value="private">Only me</option><option value="team">My team</option><option value="everyone">Everyone</option></select>
              </label>
              {error && <p role="alert" className="error">{error}</p>}
              <div style={{ display: 'flex', gap: 8 }}><button className="btn btn-primary">Save view</button><button type="button" className="btn" onClick={() => setSaving(false)}>Cancel</button></div>
            </form>
            {views.some((v) => v.mine) && (
              <div>
                <h2>Your views</h2>
                <ul className="links">{views.filter((v) => v.mine).map((v) => <li key={v.id}>{v.name} <button className="link-btn" onClick={async () => { await api('DELETE', `/views/${v.id}`); load(); }}>Delete</button></li>)}</ul>
              </div>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
