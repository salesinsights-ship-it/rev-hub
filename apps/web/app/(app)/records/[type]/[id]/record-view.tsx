'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RecordForm } from '@/components/record-form';
import { RefPicker } from '@/components/ref-picker';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { isAdminRole, useFields, useMe, type Field } from '@/components/lookups';
import { api, ApiError } from '@/lib/client';
import { byKey, bySlug, cell, LEAD_STATUS, money, when, type Refs, type Row } from '@/lib/objects';

interface RecordData { record: Row; title: string; can: { edit: boolean; delete: boolean }; related: Record<string, (Row & { linkId?: string; linkLabel?: string })[]>; refs: Refs }
interface HistoryRow { id: number; propertyKey: string; oldValue: unknown; newValue: unknown; changedBy: string | null; changeSource: string; changedAt: string }

const RELATED: Record<string, { key: string; objectKey: string; label: string }[]> = {
  school_group: [{ key: 'branches', objectKey: 'school_branch', label: 'School branches' }, { key: 'contacts', objectKey: 'contact', label: 'Contacts' }, { key: 'deals', objectKey: 'deal', label: 'Deals' }],
  school_branch: [{ key: 'contacts', objectKey: 'contact', label: 'Contacts' }, { key: 'deals', objectKey: 'deal', label: 'Deals' }, { key: 'leads', objectKey: 'lead', label: 'Leads' }],
  contact: [{ key: 'deals', objectKey: 'deal', label: 'Deals' }, { key: 'leads', objectKey: 'lead', label: 'Leads' }, { key: 'branches', objectKey: 'school_branch', label: 'Other school branches' }],
  lead: [{ key: 'deals', objectKey: 'deal', label: 'Deal from this lead' }],
  deal: [{ key: 'branches', objectKey: 'school_branch', label: 'School branches' }, { key: 'contacts', objectKey: 'contact', label: 'Contacts' }, { key: 'groups', objectKey: 'school_group', label: 'School groups' }],
};

function show(f: Field | undefined, v: unknown, refs: Refs, r: Row): string {
  if (v === null || v === undefined || v === '') return '—';
  if (!f) return String(v);
  if (f.type === 'user') return refs.users?.[String(v)] ?? '—';
  if (f.type === 'ref') return refs[f.ref === 'school_branch' ? 'school_branch' : f.ref!]?.[String(v)] ?? String(v);
  if (f.type === 'money') return money(v, String(r.currency ?? 'INR'));
  if (f.type === 'date') return when(v);
  if (f.name === 'status') return LEAD_STATUS[String(v)] ?? String(v);
  if (f.name === 'whatsappConsent') return ({ unknown: 'Not asked', opted_in: 'Opted in', opted_out: 'Opted out' } as Record<string, string>)[String(v)] ?? String(v);
  return String(v);
}

export function RecordView({ slug, id }: { slug: string; id: string }) {
  const o = bySlug(slug)!;
  const router = useRouter();
  const me = useMe();
  const fields = useFields(slug);
  const [data, setData] = useState<RecordData | null>(null);
  const [history, setHistory] = useState<{ rows: HistoryRow[]; refs: Refs } | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const [d, h, ts] = await Promise.all([
        api<RecordData>('GET', `/records/${slug}/${id}`), api<{ rows: HistoryRow[]; refs: Refs }>('GET', `/records/${slug}/${id}/history`),
        api<Task[]>('GET', `/tasks?recordType=${slug}&recordId=${id}`).catch(() => [] as Task[]),
      ]);
      setData(d); setHistory(h); setTasks(ts); setError('');
    } catch (e) { setError(e instanceof ApiError && e.status === 404 ? 'This record does not exist, or your role cannot see it.' : (e as Error).message); }
  }, [slug, id]);
  useEffect(() => { load(); }, [load]);

  if (error && !data) return <><Link href={`/records/${slug}`}>← {o.plural}</Link><p role="alert" className="error">{error}</p></>;
  if (!data || !fields) return <p className="muted">Loading…</p>;
  const r = data.record;
  const admin = isAdminRole(me?.role);
  const fieldOf = (k: string) => fields.find((f) => f.name === k);

  return (
    <>
      <Link href={`/records/${slug}`}>← {o.plural}</Link>
      <div className="row-between">
        <div>
          <h1>{data.title || 'Untitled'}</h1>
          <span className="muted">{o.singular}{r.ownerId ? ` · Owner: ${data.refs.users?.[String(r.ownerId)] ?? ''}` : ''}{o.key === 'deal' && r.stageId ? ` · ${data.refs.stage?.[String(r.stageId)]}` : ''}</span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {o.key === 'lead' && !r.convertedDealId && r.status !== 'disqualified' && data.can.edit && (
            <button className="btn btn-primary" onClick={async () => {
              try { const res = await api<{ dealId: string }>('POST', `/leads/${id}/convert`, {}); router.push(`/records/deals/${res.dealId}`); }
              catch (e) { setNotice((e as Error).message); }
            }}>Qualify and create deal</button>
          )}
          {data.can.edit && !editing && <button className="btn" onClick={() => setEditing(true)}>Edit</button>}
          {data.can.delete && <button className="btn" onClick={async () => {
            if (!window.confirm(`Move this ${o.singular.toLowerCase()} to the recycle bin? Admins can restore it for 90 days.`)) return;
            await api('DELETE', `/records/${slug}/${id}`); router.push(`/records/${slug}`);
          }}>Delete</button>}
        </div>
      </div>
      {notice && <p role="alert" className="error">{notice}</p>}

      <div className="three">
        <section className="card" aria-label="Properties">
          <h2 style={{ marginBottom: 12 }}>Properties</h2>
          {editing ? (
            <RecordForm fields={fields} initial={r} refs={data.refs} mode="edit" isAdmin={admin} onCancel={() => setEditing(false)}
              onSubmit={async (changes) => { if (Object.keys(changes).length) await api('PATCH', `/records/${slug}/${id}`, changes); setEditing(false); await load(); }} />
          ) : (
            <dl className="props">
              {fields.filter((f) => !(f.name === 'disqualifyReason' && !r.disqualifyReason) && !(f.name === 'lostReason' && !r.lostReason)).map((f) => (
                <div key={f.name}><dt>{f.label}</dt><dd>{show(f, r[f.name], data.refs, r)}</dd></div>
              ))}
              {o.key === 'school_group' && <div><dt>Branches</dt><dd>{String(r.branchCount ?? 0)}</dd></div>}
              {o.key === 'deal' && <div><dt>Probability</dt><dd>{r.probability === null ? '—' : `${r.probability}%`}</dd></div>}
              {o.key === 'deal' && r.currency !== 'INR' && <div><dt>Amount in INR</dt><dd>{r.amountInr === null ? 'Needs an exchange rate' : money(r.amountInr)}</dd></div>}
              <div><dt>Created</dt><dd>{when(r.createdAt, true)}{r.createdBy ? ` by ${data.refs.users?.[String(r.createdBy)] ?? ''}` : ''}</dd></div>
            </dl>
          )}
        </section>

        <section className="card" aria-label="Timeline">
          <h2 style={{ marginBottom: 8 }}>Tasks</h2>
          <ul className="task-list">{tasks.map((t) => <TaskRow key={t.id} task={t} onChange={load} />)}{tasks.length === 0 && <li className="muted">No tasks yet.</li>}</ul>
          {me?.role !== 'Read Only' && me?.role !== 'Manager' && <NewTask link={{ objectType: o.key, recordId: id }} onCreated={load} />}
          <h2 style={{ margin: '20px 0 8px' }}>Timeline</h2>
          <p className="muted" style={{ marginTop: 0 }}>Logged calls, emails and meetings arrive with Stage 9. Every change is listed here now.</p>
          {o.key === 'deal' && Array.isArray(data.related.stageHistory) && (
            <ol className="timeline">
              {(data.related.stageHistory as unknown as { id: string; toStageId: string; enteredAt: string; exitedAt: string | null }[]).slice().reverse().map((h) => (
                <li key={h.id}><strong>{data.refs.stage?.[h.toStageId]}</strong> <span className="muted">from {when(h.enteredAt, true)}{h.exitedAt ? ` to ${when(h.exitedAt, true)}` : ' (now)'}</span></li>
              ))}
            </ol>
          )}
          <ol className="timeline">
            {history?.rows.map((h) => (
              <li key={h.id}>
                <span>{fieldOf(h.propertyKey)?.label ?? h.propertyKey}: {show(fieldOf(h.propertyKey), h.oldValue, { ...data.refs, ...history.refs }, r)} → <strong>{show(fieldOf(h.propertyKey), h.newValue, { ...data.refs, ...history.refs }, r)}</strong></span>
                <span className="muted"> · {history.refs.users?.[String(h.changedBy)] ?? 'System'}, {when(h.changedAt, true)}</span>
              </li>
            ))}
            {history?.rows.length === 0 && <li className="muted">No changes since it was created.</li>}
          </ol>
        </section>

        <section className="card" aria-label="Linked records" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {(RELATED[o.key] ?? []).map((g) => {
            const rows = (data.related[g.key] ?? []) as (Row & { linkId?: string; linkLabel?: string })[];
            const ro = byKey(g.objectKey)!;
            return (
              <div key={g.key}>
                <h2>{g.label} <span className="muted">({rows.length})</span></h2>
                <ul className="links">
                  {rows.map((x) => (
                    <li key={x.id}>
                      <Link href={`/records/${ro.slug}/${x.id}`}>{ro.title(x)}</Link>
                      {x.linkLabel && <span className="pill" style={{ marginLeft: 6 }}>{x.linkLabel}</span>}
                      {g.objectKey === 'deal' && <span className="muted"> · {cell(ro, ro.columns[2], x, data.refs)} {x.amount ? `· ${money(x.amount, String(x.currency))}` : ''}</span>}
                      {x.linkId && data.can.edit && (o.key === 'deal' || o.key === 'contact') && (
                        <button className="link-btn" aria-label={`Remove link to ${ro.title(x)}`} onClick={async () => { await api('DELETE', `/records/${slug}/${id}/links/${x.linkId}`); await load(); }}>Remove</button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {data.can.edit && (o.key === 'deal' || o.key === 'contact') && <AddLink fromKey={o.key} onAdd={async (typeId, toId) => { await api('POST', `/records/${slug}/${id}/links`, { typeId, toId }); await load(); }} />}
          {o.key === 'lead' && r.convertedDealId ? <p className="muted">Converted {when(r.convertedAt, true)}.</p> : null}
        </section>
      </div>
    </>
  );
}

function AddLink({ fromKey, onAdd }: { fromKey: string; onAdd: (typeId: string, toId: string) => Promise<void> }) {
  const [types, setTypes] = useState<{ id: string; fromType: string; toType: string; label: string }[]>([]);
  const [typeId, setTypeId] = useState('');
  const [toId, setToId] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api<typeof types>('GET', '/link-types').then((t) => setTypes(t.filter((x) => x.fromType === fromKey))); }, [fromKey]);
  const type = types.find((t) => t.id === typeId);
  return (
    <form className="form" onSubmit={async (e) => { e.preventDefault(); if (!typeId || !toId) return; setErr(''); try { await onAdd(typeId, toId); setToId(null); } catch (x) { setErr((x as Error).message); } }}>
      <h2>Add a link</h2>
      <select className="input" aria-label="Link label" value={typeId} onChange={(e) => { setTypeId(e.target.value); setToId(null); }}>
        <option value="">Choose a label…</option>
        {types.map((t) => <option key={t.id} value={t.id}>{t.label} ({byKey(t.toType)?.singular.toLowerCase()})</option>)}
      </select>
      {type && <RefPicker key={type.id} objectKey={type.toType} value={toId} onChange={(id) => setToId(id)} />}
      {err && <p role="alert" className="error">{err}</p>}
      <button className="btn" disabled={!typeId || !toId}>Link</button>
    </form>
  );
}
