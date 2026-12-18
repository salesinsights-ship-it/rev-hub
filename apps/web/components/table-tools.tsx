'use client';
import { ColoredSelect } from '@/components/colored-select';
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
  const [reason, setReason] = useState('');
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
      <ColoredSelect className="input compact" aria-label="Field to change" value={field} onChange={(e) => { setField(e.target.value); setValue(''); setReason(''); }}>
        {editable.map((x) => <option key={x.name} value={x.name}>{x.name === 'ownerId' ? 'Owner' : x.label}</option>)}
      </ColoredSelect>
      {f?.type === 'user' ? (
        <ColoredSelect className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)}><option value="">No owner</option>{lk?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</ColoredSelect>
      ) : f?.custom && f.type === 'checkbox' ? (
        <ColoredSelect className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)}><option value="">— clear —</option><option value="true">Yes</option><option value="false">No</option></ColoredSelect>
      ) : f?.values || f?.suggestions?.length ? (
        <ColoredSelect className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)}><option value="">— clear —</option>{(f.values ?? f.suggestions ?? []).map((v) => <option key={v} value={v}>{LEAD_STATUS[v] ?? v}</option>)}</ColoredSelect>
      ) : (
        <input className="input compact" aria-label="New value" value={value} onChange={(e) => setValue(e.target.value)} placeholder="New value (empty clears it)" type={f?.type === 'date' ? 'date' : f?.type === 'int' || f?.type === 'money' || f?.type === 'number' ? 'number' : 'text'} />
      )}
      {((field === 'status' && value === 'disqualified') || (field === 'leadStatus' && /^disqualified$/i.test(value))) && (
        <input className="input compact" aria-label="Disqualification reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Disqualification reason *" />
      )}
      <Button size="sm" loading={busy} onClick={() => run({ action: 'update', changes: { [field]: value || null, ...(reason ? { disqualifyReason: reason } : {}) } }, 'Updated')}>Apply to {n.toLocaleString('en-IN')}</Button>
      {canDelete && <Button size="sm" variant="danger" icon="trash" disabled={busy} onClick={async () => {
        if (await confirm({ title: `Delete ${n.toLocaleString('en-IN')} record${n === 1 ? '' : 's'}?`, body: 'They go to the recycle bin, where an admin can restore them for 90 days.', confirm: 'Move to recycle bin', danger: true })) run({ action: 'delete' }, 'Moved to the recycle bin:');
      }}>Delete</Button>}
      <button className="link-btn" onClick={onClear}>Clear</button>
      {error && <span role="alert" className="error">{error}</span>}
    </div>
  );
}

export interface SavedView {
  id: string;
  name: string;
  visibility: 'private' | 'team' | 'everyone';
  filter: Record<string, unknown>;
  sort: { key: string; dir: 'asc' | 'desc' } | null;
  columns?: string[];
  isDefault?: boolean;
  mine: boolean;
}

/** Saved views (FR-RC-3 + Phase 7): open, save, update, rename, duplicate, set default, and delete views. */
export function ViewsMenu({
  slug,
  current,
  activeViewId,
  onApply,
  onLoaded,
  canShare,
}: {
  slug: string;
  current: { filter: Record<string, unknown>; sort: { key: string; dir: 'asc' | 'desc' } | null; columns?: string[] };
  activeViewId?: string | null;
  onApply: (v: SavedView | null) => void;
  onLoaded?: (views: SavedView[]) => void;
  canShare: boolean;
}) {
  const [views, setViews] = useState<SavedView[]>([]);
  const [saving, setSaving] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [error, setError] = useState('');
  const { toast, confirm } = useFeedback();

  const load = () =>
    api<SavedView[]>('GET', `/records/${slug}/views`)
      .then((list) => { setViews(list); onLoaded?.(list); })
      .catch(() => setViews([]));

  useEffect(() => {
    let live = true;
    api<SavedView[]>('GET', `/records/${slug}/views`)
      .then((list) => { if (live) { setViews(list); onLoaded?.(list); } })
      .catch(() => { if (live) setViews([]); });
    return () => { live = false; };
  }, [slug]);

  const activeView = views.find((v) => v.id === activeViewId);

  return (
    <>
      <ColoredSelect
        className="input"
        aria-label="Saved view"
        value={activeViewId ?? ''}
        onChange={(e) => {
          const val = e.target.value;
          if (val === '__save') setSaving(true);
          else if (val === '__update' && activeView) {
            api('PATCH', `/views/${activeView.id}`, { filter: current.filter, sort: current.sort, columns: current.columns ?? [] })
              .then(() => { toast(`Updated view “${activeView.name}”.`); load(); })
              .catch((x) => toast((x as Error).message, 'danger'));
          } else if (val === '__all' || val === '') onApply(null);
          else onApply(views.find((v) => v.id === val) ?? null);
        }}
      >
        <option value="">All records (views…)</option>
        {views.map((v) => (
          <option key={v.id} value={v.id}>
            {v.isDefault ? '★ ' : ''}{v.name}{v.visibility !== 'private' ? ` (${v.visibility === 'team' ? 'team' : 'everyone'})` : ''}
          </option>
        ))}
        {activeView && activeView.mine && <option value="__update">Update “{activeView.name}”</option>}
        <option value="__save">Save / manage views…</option>
      </ColoredSelect>
      {saving && (
        <Dialog title="Save or manage views" description="Keep your search, advanced filters, sort order, and columns for one-click reuse." onClose={() => { setSaving(false); setRenamingId(null); }}>
          <form
            className="form"
            onSubmit={async (e) => {
              e.preventDefault();
              setError('');
              const f = new FormData(e.currentTarget);
              try {
                const res = await api<{ id: string }>('POST', `/records/${slug}/views`, {
                  name: f.get('name'),
                  visibility: f.get('visibility') ?? 'private',
                  filter: current.filter,
                  sort: current.sort,
                  columns: current.columns ?? [],
                  isDefault: f.get('isDefault') === 'on',
                });
                setSaving(false);
                toast(`View “${f.get('name')}” saved.`);
                const list = await api<SavedView[]>('GET', `/records/${slug}/views`);
                setViews(list);
                onLoaded?.(list);
                const created = list.find((v) => v.id === res.id);
                if (created) onApply(created);
              } catch (x) {
                setError((x as Error).message);
              }
            }}
          >
            <label className="field"><span>New view name<span className="req">*</span></span><input className="input" name="name" required placeholder="For example: Qualified leads this month" /></label>
            <label className="field"><span>Who can use it</span>
              <ColoredSelect className="input" name="visibility" disabled={!canShare}><option value="private">Only me</option><option value="team">My team</option><option value="everyone">Everyone</option></ColoredSelect>
            </label>
            <label className="cf-check">
              <input type="checkbox" name="isDefault" />
              <span>Set as my default view for this module</span>
            </label>
            {error && <p role="alert" className="error">{error}</p>}
            <div className="form-actions"><Button variant="primary">Save new view</Button><Button type="button" onClick={() => setSaving(false)}>Close</Button></div>
          </form>

          {views.length > 0 && (
            <div className="stack-sm" style={{ marginTop: 12 }}>
              <h3>Saved views</h3>
              <ul className="links">
                {views.map((v) => (
                  <li key={v.id} style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    {renamingId === v.id ? (
                      <form
                        style={{ display: 'flex', gap: 6, flex: 1 }}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!renameText.trim()) return;
                          try {
                            await api('PATCH', `/views/${v.id}`, { name: renameText.trim() });
                            setRenamingId(null);
                            toast('View renamed.');
                            await load();
                          } catch (x) { toast((x as Error).message, 'danger'); }
                        }}
                      >
                        <input className="input compact" value={renameText} onChange={(e) => setRenameText(e.target.value)} autoFocus aria-label="Rename view" />
                        <Button size="sm" variant="primary">Save</Button>
                        <Button size="sm" type="button" onClick={() => setRenamingId(null)}>Cancel</Button>
                      </form>
                    ) : (
                      <>
                        <span>
                          {v.isDefault ? '★ ' : ''}<strong>{v.name}</strong>{' '}
                          <span className="small muted">{v.visibility !== 'private' ? `(${v.visibility})` : ''}</span>
                        </span>
                        <span className="row-actions" style={{ marginLeft: 'auto' }}>
                          <button type="button" className="link-btn" onClick={() => { onApply(v); setSaving(false); }}>Open</button>
                          <button type="button" className="link-btn" onClick={async () => {
                            try { await api('POST', `/views/${v.id}/duplicate`); toast(`Duplicated “${v.name}”.`); await load(); }
                            catch (x) { toast((x as Error).message, 'danger'); }
                          }}>Duplicate</button>
                          {v.mine && (
                            <>
                              <button type="button" className="link-btn" onClick={() => { setRenamingId(v.id); setRenameText(v.name); }}>Rename</button>
                              <button type="button" className="link-btn" onClick={async () => {
                                try {
                                  await api('POST', `/views/${v.id}/default`, { isDefault: !v.isDefault });
                                  toast(v.isDefault ? 'Default view cleared.' : `“${v.name}” set as default.`);
                                  await load();
                                } catch (x) { toast((x as Error).message, 'danger'); }
                              }}>{v.isDefault ? 'Unset default' : 'Set default'}</button>
                              <button type="button" className="link-btn danger" onClick={async () => {
                                if (await confirm({ title: `Delete the view “${v.name}”?`, confirm: 'Delete view', danger: true })) {
                                  await api('DELETE', `/views/${v.id}`);
                                  if (activeViewId === v.id) onApply(null);
                                  await load();
                                }
                              }}>Delete</button>
                            </>
                          )}
                        </span>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
