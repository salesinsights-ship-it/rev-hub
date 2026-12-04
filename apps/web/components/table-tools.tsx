'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/client';
import { LEAD_STATUS } from '@/lib/objects';
import { useLookups, type Field } from './lookups';
import { Button, Dialog, useFeedback } from './ui';

const NOT_IN_BULK = new Set(['pipelineId', 'stageId', 'originalSource', 'originalSourceDetail', 'email', 'firstName', 'lastName', 'name', 'schoolName', 'title']);

/** Bar shown when rows are selected: assign owner, change one field, delete. */
export function BulkBar({ slug, fields, count, total, allMatching, onAllMatching, target, onDone, onClear, canDelete, extra }: {
  slug: string; fields: Field[]; count: number; total: number; allMatching: boolean; onAllMatching: () => void;
  target: Record<string, unknown>; onDone: (message: string) => void; onClear: () => void; canDelete: boolean; extra?: ReactNode;
}) {
  const lk = useLookups();
  const { confirm } = useFeedback();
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
      <span className="sr-only">Change a field for the selected records:</span>
      {!allMatching && count < total && <button className="link-btn" onClick={onAllMatching}>Select all {total.toLocaleString('en-IN')} matching</button>}
      {extra}
      <select className="input compact" aria-label="Field to change" value={field} onChange={(e) => { setField(e.target.value); setValue(''); }}>
        {editable.map((x) => <option key={x.name} value={x.name}>{x.name === 'ownerId' ? 'Owner' : x.label}</option>)}
      </select>
      {f?.type === 'user' ? (
        <select className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)}><option value="">No owner</option>{lk?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      ) : f?.custom && f.type === 'checkbox' ? (
        <select className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)}><option value="">— clear —</option><option value="true">Yes</option><option value="false">No</option></select>
      ) : f?.values ? (
        <select className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)}><option value="">— clear —</option>{f.values.map((v) => <option key={v} value={v}>{LEAD_STATUS[v] ?? v}</option>)}</select>
      ) : (
        <input className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)} placeholder="New value (empty clears it)" type={f?.type === 'date' ? 'date' : f?.type === 'int' || f?.type === 'money' || f?.type === 'number' ? 'number' : 'text'} />
      )}
      <Button size="sm" loading={busy} onClick={() => run({ action: 'update', changes: { [field]: value || null } }, 'Updated')}>Apply to {n.toLocaleString('en-IN')}</Button>
      {canDelete && <Button size="sm" variant="danger" icon="trash" disabled={busy} onClick={async () => {
        if (await confirm({ title: `Delete ${n.toLocaleString('en-IN')} record${n === 1 ? '' : 's'}?`, body: 'They go to the recycle bin, where an admin can restore them for 90 days.', confirm: 'Move to recycle bin', danger: true })) run({ action: 'delete' }, 'Moved to the recycle bin:');
      }}>Delete</Button>}
      <button className="link-btn" onClick={onClear}>Clear</button>
      {error && <span role="alert" className="error">{error}</span>}
    </div>
  );
}

export interface SavedView { id: string; name: string; visibility: 'private' | 'team' | 'everyone'; filter: Record<string, string>; sort: { key: string; dir: 'asc' | 'desc' } | null; columns?: string[]; mine: boolean }

/** Saved views (FR-RC-3): pick one to apply its filters and sort; save the current table as a view. */
export function ViewsMenu({ slug, current, onApply, canShare }: { slug: string; current: { filter: Record<string, string>; sort: { key: string; dir: 'asc' | 'desc' } | null; columns?: string[] }; onApply: (v: SavedView | null) => void; canShare: boolean }) {
  const [views, setViews] = useState<SavedView[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { toast, confirm } = useFeedback();
  const load = () => api<SavedView[]>('GET', `/records/${slug}/views`).then(setViews).catch(() => setViews([]));
  useEffect(() => { api<SavedView[]>('GET', `/records/${slug}/views`).then(setViews).catch(() => setViews([])); }, [slug]);
  return (
    <>
      <select className="input" aria-label="Saved view" value="" onChange={(e) => { if (e.target.value === '__save') setSaving(true); else if (e.target.value === '__all') onApply(null); else onApply(views.find((v) => v.id === e.target.value) ?? null); }}>
        <option value="">Views…</option>
        <option value="__all">All records</option>
        {views.map((v) => <option key={v.id} value={v.id}>{v.name}{v.visibility !== 'private' ? ` (${v.visibility === 'team' ? 'team' : 'everyone'})` : ''}</option>)}
        <option value="__save">Save current view…</option>
      </select>
      {saving && (
        <Dialog title="Save this view" description="Keeps the current search, filters and sort, so you can come back to it in one click." onClose={() => setSaving(false)}>
          <form className="form" onSubmit={async (e) => {
            e.preventDefault(); setError('');
            const f = new FormData(e.currentTarget);
            try { await api('POST', `/records/${slug}/views`, { name: f.get('name'), visibility: f.get('visibility') ?? 'private', filter: current.filter, sort: current.sort, columns: current.columns ?? [] }); setSaving(false); toast(`View “${f.get('name')}” saved.`); load(); }
            catch (x) { setError((x as Error).message); }
          }}>
            <label className="field"><span>Name<span className="req">*</span></span><input className="input" name="name" required placeholder="For example: My new leads" /></label>
            <label className="field"><span>Who can use it</span>
              <select className="input" name="visibility" disabled={!canShare}><option value="private">Only me</option><option value="team">My team</option><option value="everyone">Everyone</option></select>
            </label>
            {error && <p role="alert" className="error">{error}</p>}
            <div className="form-actions"><Button variant="primary">Save view</Button><Button type="button" onClick={() => setSaving(false)}>Cancel</Button></div>
          </form>
          {views.some((v) => v.mine) && (
            <div className="stack-sm">
              <h3>Your views</h3>
              <ul className="links">{views.filter((v) => v.mine).map((v) => <li key={v.id}><span>{v.name}</span><button className="link-btn danger" onClick={async () => { if (await confirm({ title: `Delete the view “${v.name}”?`, confirm: 'Delete view', danger: true })) { await api('DELETE', `/views/${v.id}`); load(); } }}>Delete</button></li>)}</ul>
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
