'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { RecordForm } from '@/components/record-form';
import { RefPicker } from '@/components/ref-picker';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { SendEmailButton } from '@/components/send-email-button';
import { SendWhatsAppButton } from '@/components/send-whatsapp-button';
import { ActivityItem, LogActivity, type Activity, type ActivityType } from '@/components/activities';
import { OBJECT_ICON } from '@/components/command-palette';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, ButtonLink, Card, EmptyState, PageHeader, Skeleton, toneFor, useFeedback } from '@/components/ui';
import { isAdminRole, useFields, useMe, type Field } from '@/components/lookups';
import { api, ApiError } from '@/lib/client';
import { customDisplay, valueOf } from '@/lib/custom';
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

type TimelineFilter = 'all' | ActivityType | 'changes';
const FILTERS: [TimelineFilter, string][] = [['all', 'All'], ['note', 'Notes'], ['call', 'Calls'], ['meeting', 'Meetings'], ['email', 'Emails'], ['whatsapp', 'WhatsApp'], ['changes', 'Changes']];

const SOURCE: Record<string, string> = { import: 'from an import', bulk: 'bulk edit', api: 'through the API', workflow: 'automation' };

function show(f: Field | undefined, v: unknown, refs: Refs, r: Row): string {
  if (v === null || v === undefined || v === '') return '—';
  if (!f) return String(v);
  if (f.custom) return customDisplay(f.type, v) || '—';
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
  const [activities, setActivities] = useState<Activity[]>([]);
  const [filter, setFilter] = useState<TimelineFilter>('all');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [converting, setConverting] = useState(false);
  const { toast, confirm } = useFeedback();

  const load = useCallback(async () => {
    try {
      const [d, h, ts, acts] = await Promise.all([
        api<RecordData>('GET', `/records/${slug}/${id}`), api<{ rows: HistoryRow[]; refs: Refs }>('GET', `/records/${slug}/${id}/history`),
        api<Task[]>('GET', `/tasks?recordType=${slug}&recordId=${id}`).catch(() => [] as Task[]),
        api<Activity[]>('GET', `/activities?recordType=${slug}&recordId=${id}`).catch(() => [] as Activity[]),
      ]);
      setData(d); setHistory(h); setTasks(ts); setActivities(acts); setError('');
    } catch (e) { setError(e instanceof ApiError && e.status === 404 ? 'This record does not exist, or your role cannot see it.' : (e as Error).message); }
  }, [slug, id]);
  useEffect(() => { load(); }, [load]);

  if (error && !data) return (
    <>
      <PageHeader back={{ href: `/records/${slug}`, label: o.plural }} title={o.singular} />
      <Card><EmptyState icon="alert" title="Can't open this record" action={<ButtonLink href={`/records/${slug}`}>Back to {o.plural.toLowerCase()}</ButtonLink>}>{error}</EmptyState></Card>
    </>
  );
  if (!data || !fields) return (
    <div className="stack" aria-busy="true" aria-label="Loading record">
      <Skeleton width={120} height={12} /><Skeleton width="40%" height={26} />
      <div className="three"><Card><div className="stack-sm">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} />)}</div></Card><Card><div className="stack-sm">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} />)}</div></Card><Card><Skeleton /></Card></div>
    </div>
  );
  const r = data.record;
  const admin = isAdminRole(me?.role);
  const fieldOf = (k: string) => fields.find((f) => f.name === k);
  const canTask = !!me && me.role !== 'Read Only' && me.role !== 'Manager';
  const stageName = o.key === 'deal' && r.stageId ? data.refs.stage?.[String(r.stageId)] : null;
  const shownFields = fields.filter((f) => !(f.name === 'disqualifyReason' && !r.disqualifyReason) && !(f.name === 'lostReason' && !r.lostReason));
  const openTasks = tasks.filter((t) => t.status !== 'done');
  const doneTasks = tasks.filter((t) => t.status === 'done');
  const allRefs = { ...data.refs, ...(history?.refs ?? {}) };

  // One timeline, newest first: logged notes, calls and meetings, field changes and (for deals) stage moves.
  type Entry = { key: string; at: number; kind: 'activity' | 'change' | 'stage'; node: ReactNode };
  const entries: Entry[] = [];
  if (filter !== 'changes') {
    for (const a of activities) {
      if (filter !== 'all' && a.type !== filter) continue;
      entries.push({ key: `a-${a.id}`, at: new Date(a.occurredAt ?? a.createdAt).getTime(), kind: 'activity', node: <ActivityItem key={`a-${a.id}`} activity={a} onChange={load} /> });
    }
  }
  if (filter === 'all' || filter === 'changes') {
    if (o.key === 'deal' && Array.isArray(data.related.stageHistory)) {
      for (const h of data.related.stageHistory as unknown as { id: string; toStageId: string; enteredAt: string; exitedAt: string | null }[]) {
        entries.push({ key: `s-${h.id}`, at: new Date(h.enteredAt).getTime(), kind: 'stage', node: (
          <li key={`s-${h.id}`} className="stage"><span>Stage <strong>{data.refs.stage?.[h.toStageId]}</strong></span><span className="when">{when(h.enteredAt, true)}{h.exitedAt ? ` to ${when(h.exitedAt, true)}` : ', current stage'}</span></li>
        ) });
      }
    }
    for (const h of history?.rows.filter((x) => fieldOf(x.propertyKey) || x.propertyKey === 'probability') ?? []) {
      entries.push({ key: `h-${h.id}`, at: new Date(h.changedAt).getTime(), kind: 'change', node: (
        <li key={`h-${h.id}`}>
          <span>{fieldOf(h.propertyKey)?.label ?? 'Probability'}: <span className="muted">{show(fieldOf(h.propertyKey), h.oldValue, allRefs, r)}</span> → <strong>{show(fieldOf(h.propertyKey), h.newValue, allRefs, r)}</strong></span>
          <span className="when">{history?.refs.users?.[String(h.changedBy)] ?? 'System'} · {when(h.changedAt, true)}{SOURCE[h.changeSource] ? ` · ${SOURCE[h.changeSource]}` : ''}</span>
        </li>
      ) });
    }
  }
  entries.sort((x, y) => y.at - x.at);
  const counts = { note: 0, call: 0, meeting: 0, email: 0, whatsapp: 0 } as Record<ActivityType, number>;
  for (const a of activities) counts[a.type]++;

  return (
    <>
      <div className="record-head">
        <div className="stack-sm">
          <Link className="back-link" href={`/records/${slug}`}><Icon name="chevronLeft" size={14} />{o.plural}</Link>
          <div className="record-title">
            <span className="record-icon" aria-hidden><Icon name={OBJECT_ICON[o.key]!} size={20} /></span>
            <div>
              <h1>{data.title || 'Untitled'}</h1>
              <div className="record-meta">
                <span>{o.singular}</span>
                {o.key === 'lead' && r.status ? <Badge tone={toneFor(String(r.status))}>{LEAD_STATUS[String(r.status)]}</Badge> : null}
                {stageName && <Badge tone={/won/i.test(stageName) ? 'success' : /lost/i.test(stageName) ? 'danger' : 'info'}>{stageName}</Badge>}
                {o.key === 'deal' && r.amount ? <span>{money(r.amount, String(r.currency ?? 'INR'))}</span> : null}
                <span>Owner: {r.ownerId ? data.refs.users?.[String(r.ownerId)] ?? '' : 'nobody'}</span>
              </div>
            </div>
          </div>
        </div>
        <div className="page-actions">
          {o.key === 'lead' && !r.convertedDealId && r.status !== 'disqualified' && data.can.edit && (
            <Button variant="primary" icon="deal" loading={converting} onClick={async () => {
              setConverting(true);
              try { const res = await api<{ dealId: string }>('POST', `/leads/${id}/convert`, {}); toast('Lead qualified. Deal created.'); router.push(`/records/deals/${res.dealId}`); }
              catch (e) { toast((e as Error).message, 'danger'); setConverting(false); }
            }}>Qualify and create deal</Button>
          )}
          {o.key === 'contact' && canTask && <SendEmailButton target={{ ids: [id] }} size="md" variant="secondary" />}
          {o.key === 'contact' && canTask && <SendWhatsAppButton target={{ ids: [id] }} size="md" label="WhatsApp" />}
          {data.can.edit && !editing && <Button icon="edit" onClick={() => setEditing(true)}>Edit</Button>}
          {data.can.delete && <Button variant="ghost" icon="trash" onClick={async () => {
            if (!(await confirm({ title: `Delete this ${o.singular.toLowerCase()}?`, body: 'It goes to the recycle bin. An admin can restore it, with its history, for 90 days.', confirm: 'Move to recycle bin', danger: true }))) return;
            try {
              try { await api('DELETE', `/records/${slug}/${id}`); }
              catch (e) {
                // Other records point at this one: say which, and delete only if the person still wants to.
                if (!(e instanceof ApiError && e.status === 409 && e.details?.linked)) throw e;
                if (!(await confirm({ title: 'Other records point at this one', body: `${e.message} Delete it anyway?`, confirm: 'Delete anyway', danger: true }))) return;
                await api('DELETE', `/records/${slug}/${id}?confirmLinked=1`);
              }
              toast(`${o.singular} moved to the recycle bin.`); router.push(`/records/${slug}`);
            }
            catch (e) { toast((e as Error).message, 'danger'); }
          }}>Delete</Button>}
        </div>
      </div>
      {error && <Alert onRetry={load}>{error}</Alert>}

      <div className="three">
        <Card title="About" label="Properties">
          {editing ? (
            <RecordForm fields={fields} initial={r} refs={data.refs} mode="edit" isAdmin={admin} onCancel={() => setEditing(false)}
              onSubmit={async (changes) => { if (Object.keys(changes).length) { await api('PATCH', `/records/${slug}/${id}`, changes, r.updatedAt ? { 'if-match': String(r.updatedAt) } : undefined); toast('Changes saved.'); } setEditing(false); await load(); }} />
          ) : (
            <dl className="props">
              {shownFields.map((f) => { const v = show(f, valueOf(r, f.name), data.refs, r); return <div key={f.name}><dt>{f.label}</dt><dd className={v === '—' ? 'empty-value' : undefined}>{v}</dd></div>; })}
              {o.key === 'school_group' && <div><dt>Branches</dt><dd>{String(r.branchCount ?? 0)}</dd></div>}
              {o.key === 'deal' && <div><dt>Probability</dt><dd>{r.probability === null ? '—' : `${r.probability}%`}</dd></div>}
              {o.key === 'deal' && r.currency !== 'INR' && <div><dt>Amount in INR</dt><dd>{r.amountInr === null ? 'Needs an exchange rate' : money(r.amountInr)}</dd></div>}
              <div><dt>Created</dt><dd>{when(r.createdAt, true)}{r.createdBy ? ` by ${data.refs.users?.[String(r.createdBy)] ?? ''}` : ''}</dd></div>
            </dl>
          )}
        </Card>

        <Card label="Tasks and activity">
          <div className="section-title"><h2>Tasks {openTasks.length > 0 && <span className="muted">({openTasks.length} open)</span>}</h2></div>
          {canTask && <NewTask link={{ objectType: o.key, recordId: id }} onCreated={load} />}
          <ul className="task-list">
            {openTasks.map((t) => <TaskRow key={t.id} task={t} onChange={load} />)}
            {doneTasks.slice(0, 5).map((t) => <TaskRow key={t.id} task={t} onChange={load} />)}
          </ul>
          {tasks.length === 0 && <p className="muted small">No follow-ups yet.</p>}

          <div className="section-title"><h2>Activity {activities.length > 0 && <span className="muted">({[counts.note && `${counts.note} note${counts.note > 1 ? 's' : ''}`, counts.call && `${counts.call} call${counts.call > 1 ? 's' : ''}`, counts.meeting && `${counts.meeting} meeting${counts.meeting > 1 ? 's' : ''}`, counts.email && `${counts.email} email${counts.email > 1 ? 's' : ''}`, counts.whatsapp && `${counts.whatsapp} WhatsApp`].filter(Boolean).join(', ')})</span>}</h2></div>
          {canTask && <LogActivity recordType={slug} recordId={id} onLogged={load} />}
          <div className="segmented timeline-filter" role="group" aria-label="Show in timeline">
            {FILTERS.map(([k, label]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>)}
          </div>
          <ol className="timeline">
            {entries.map((e) => e.node)}
            {entries.length === 0 && <li><span className="muted">{filter === 'all' ? 'Nothing logged yet, and no changes since it was created.' : filter === 'changes' ? 'No changes since it was created.' : `No ${FILTERS.find(([k]) => k === filter)![1].toLowerCase()} logged yet.`}</span></li>}
          </ol>
        </Card>

        <Card label="Linked records">
          {(RELATED[o.key] ?? []).map((g) => {
            const rows = (data.related[g.key] ?? []) as (Row & { linkId?: string; linkLabel?: string })[];
            const ro = byKey(g.objectKey)!;
            return (
              <div key={g.key} className="related-group">
                <div className="section-title"><h2>{g.label} <span className="muted">{rows.length}</span></h2></div>
                {rows.length === 0 ? <p className="muted small">None yet.</p> : (
                  <ul className="links">
                    {rows.map((x) => (
                      <li key={x.id}>
                        <Icon name={OBJECT_ICON[ro.key]!} size={14} className="muted" />
                        <Link href={`/records/${ro.slug}/${x.id}`}>{ro.title(x) || 'Untitled'}</Link>
                        {x.linkLabel && <Badge>{x.linkLabel}</Badge>}
                        {g.objectKey === 'deal' && <span className="sub">{cell(ro, ro.columns[2]!, x, data.refs)}{x.amount ? ` · ${money(x.amount, String(x.currency))}` : ''}</span>}
                        {x.linkId && data.can.edit && (o.key === 'deal' || o.key === 'contact') && (
                          <button className="link-btn danger" aria-label={`Remove link to ${ro.title(x)}`} onClick={async () => { await api('DELETE', `/records/${slug}/${id}/links/${x.linkId}`); toast('Link removed.'); await load(); }}>Remove</button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
          {data.can.edit && (o.key === 'deal' || o.key === 'contact') && <div className="related-group"><AddLink fromKey={o.key} onAdd={async (typeId, toId) => { await api('POST', `/records/${slug}/${id}/links`, { typeId, toId }); toast('Linked.'); await load(); }} /></div>}
          {o.key === 'lead' && r.convertedDealId ? <p className="muted small">Converted {when(r.convertedAt, true)}.</p> : null}
        </Card>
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
    <form className="form" onSubmit={async (e) => { e.preventDefault(); if (!typeId || !toId) return; setErr(''); try { await onAdd(typeId, toId); setToId(null); setTypeId(''); } catch (x) { setErr((x as Error).message); } }}>
      <h3>Add a link</h3>
      <select className="input" aria-label="Link label" value={typeId} onChange={(e) => { setTypeId(e.target.value); setToId(null); }}>
        <option value="">Choose a label…</option>
        {types.map((t) => <option key={t.id} value={t.id}>{t.label} ({byKey(t.toType)?.singular.toLowerCase()})</option>)}
      </select>
      {type && <RefPicker key={type.id} objectKey={type.toType} value={toId} onChange={(id) => setToId(id)} />}
      {err && <p role="alert" className="error">{err}</p>}
      <div><Button size="sm" icon="link" disabled={!typeId || !toId}>Link</Button></div>
    </form>
  );
}
