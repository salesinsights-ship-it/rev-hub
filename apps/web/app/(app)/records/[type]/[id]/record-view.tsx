'use client';
import { Monogram } from '@/components/identity';
import { ColoredSelect } from '@/components/colored-select';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { DealLineItems } from '@/components/deal-line-items';
import { RecordForm } from '@/components/record-form';
import { RefPicker } from '@/components/ref-picker';
import { NewTask, TaskRow, type Task } from '@/components/tasks';
import { SendEmailButton } from '@/components/send-email-button';
import { ActivityItem, CALL_OUTCOME, LINKEDIN_STATUS, LogActivity, WHATSAPP_STATUS, type Activity, type ActivityType } from '@/components/activities';
import { OBJECT_ICON } from '@/components/command-palette';
import { Icon } from '@/components/icons';
import { useEmailRefresh, ContactChannels, ContactQuality, OutreachPanel } from '@/components/outreach';
import { Alert, Badge, Button, ButtonLink, Card, Dialog, EmptyState, PageHeader, Skeleton, toneFor, useFeedback } from '@/components/ui';
import { isAdminRole, useFields, useLookups, useMe, type Field } from '@/components/lookups';
import { api, ApiError } from '@/lib/client';
import { customDisplay, valueOf } from '@/lib/custom';
import { byKey, bySlug, cell, CONTACT_DISPOSITIONS, LEAD_STATUS, money, when, type Refs, type Row } from '@/lib/objects';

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
const FILTERS: [TimelineFilter, string][] = [['all', 'All'], ['note', 'Notes'], ['call', 'Calls'], ['meeting', 'Meetings'], ['email', 'Emails'], ['whatsapp', 'WhatsApp'], ['linkedin', 'LinkedIn'], ['changes', 'Changes']];

const SOURCE: Record<string, string> = { import: 'from an import', bulk: 'bulk edit', api: 'through the API', workflow: 'automation', system: 'system' };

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
  const [includeLinked, setIncludeLinked] = useState(true);
  const [filter, setFilter] = useState<TimelineFilter>('all');
  const [timelineSearch, setTimelineSearch] = useState('');
  const [timelineDirection, setTimelineDirection] = useState('');
  const [timelineOutcome, setTimelineOutcome] = useState('');
  const [timelineActor, setTimelineActor] = useState('');
  const [timelineFrom, setTimelineFrom] = useState('');
  const [timelineTo, setTimelineTo] = useState('');
  const [editing, setEditing] = useState(false);
  const [disqualifyOpen, setDisqualifyOpen] = useState(false);
  const [requalifyOpen, setRequalifyOpen] = useState(false);
  const [error, setError] = useState('');
  const [converting, setConverting] = useState(false);
  const { toast, confirm } = useFeedback();

  const load = useCallback(async () => {
    try {
      const actUrl = o.key === 'contact' && includeLinked
        ? `/activities?recordType=${slug}&recordId=${id}&includeLinked=1`
        : `/activities?recordType=${slug}&recordId=${id}`;
      const [d, h, ts, acts] = await Promise.all([
        api<RecordData>('GET', `/records/${slug}/${id}`), api<{ rows: HistoryRow[]; refs: Refs }>('GET', `/records/${slug}/${id}/history`),
        api<Task[]>('GET', `/tasks?recordType=${slug}&recordId=${id}`).catch(() => [] as Task[]),
        api<Activity[]>('GET', actUrl).catch(() => [] as Activity[]),
      ]);
      setData(d); setHistory(h); setTasks(ts); setActivities(acts); setError('');
    } catch (e) { setError(e instanceof ApiError && e.status === 404 ? 'This record does not exist, or your role cannot see it.' : (e as Error).message); }
  }, [slug, id, o.key, includeLinked]);
  useEffect(() => { load(); }, [load]);

  useEmailRefresh(o.key === 'contact' && !!data && !editing, data?.record.emailDisposition === 'Queued' || data?.record.emailDisposition === 'Sending', load);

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
  const isDisqualified =
    (o.key === 'lead' && r.status === 'disqualified') ||
    (o.key === 'contact' && (String(r.leadStatus ?? '').toLowerCase() === 'disqualified' || Boolean(r.disqualifiedAt)));
  const shownFields = fields.filter((f) => !(f.name === 'disqualifyReason' && !r.disqualifyReason) && !(f.name === 'lostReason' && !r.lostReason));
  const openTasks = tasks.filter((t) => t.status !== 'done');
  const doneTasks = tasks.filter((t) => t.status === 'done');
  const allRefs = { ...data.refs, ...(history?.refs ?? {}) };

  const timelineTerm = timelineSearch.trim().toLowerCase();
  const inDateRange = (ts: string | Date | null | undefined) => {
    if (!timelineFrom && !timelineTo) return true;
    if (!ts) return false;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
    if (timelineFrom && day < timelineFrom) return false;
    if (timelineTo && day > timelineTo) return false;
    return true;
  };
  const actorOptions = Array.from(new Map([
    ...activities.filter((a) => a.createdBy).map((a) => [a.createdBy!, a.createdByName ?? 'User'] as const),
    ...(history?.rows ?? []).filter((h) => h.changedBy).map((h) => [h.changedBy!, allRefs.users?.[h.changedBy!] ?? 'User'] as const),
  ]).entries());
  const timelineFiltered = Boolean(timelineTerm || timelineDirection || timelineOutcome || timelineActor || timelineFrom || timelineTo);

  type Entry = { key: string; at: number; kind: 'activity' | 'change' | 'stage'; node: ReactNode };
  const entries: Entry[] = [];
  if (filter !== 'changes') {
    for (const a of activities) {
      if (filter !== 'all' && a.type !== filter) continue;
      if (timelineDirection && a.direction !== timelineDirection) continue;
      if (timelineOutcome && a.outcome !== timelineOutcome) continue;
      if (timelineActor && a.createdBy !== timelineActor) continue;
      if (!inDateRange(a.occurredAt ?? a.createdAt)) continue;
      if (timelineTerm) {
        const hay = `${a.subject ?? ''} ${a.body ?? ''} ${a.outcome ?? ''} ${a.email?.to ?? ''} ${a.email?.from ?? ''}`.toLowerCase();
        if (!hay.includes(timelineTerm)) continue;
      }
      entries.push({ key: `a-${a.id}`, at: new Date(a.occurredAt ?? a.createdAt).getTime(), kind: 'activity', node: <ActivityItem key={`a-${a.id}`} activity={a} onChange={load} /> });
    }
  }
  if ((filter === 'all' || filter === 'changes') && !timelineDirection && !timelineOutcome) {
    if (o.key === 'deal' && Array.isArray(data.related.stageHistory)) {
      for (const h of data.related.stageHistory as unknown as { id: string; toStageId: string; enteredAt: string; exitedAt: string | null }[]) {
        if (timelineActor) continue;
        if (!inDateRange(h.enteredAt)) continue;
        const stName = data.refs.stage?.[h.toStageId] ?? '';
        if (timelineTerm && !`stage ${stName}`.toLowerCase().includes(timelineTerm)) continue;
        entries.push({ key: `s-${h.id}`, at: new Date(h.enteredAt).getTime(), kind: 'stage', node: (
          <li key={`s-${h.id}`} className="stage"><span>Stage <strong>{stName}</strong></span><span className="when">{when(h.enteredAt, true)}{h.exitedAt ? ` to ${when(h.exitedAt, true)}` : ', current stage'}</span></li>
        ) });
      }
    }
    for (const h of history?.rows.filter((x) => fieldOf(x.propertyKey) || ['probability', 'verifiedAt', 'mergedFrom', 'mergedInto'].includes(x.propertyKey)) ?? []) {
      if (timelineActor && h.changedBy !== timelineActor) continue;
      if (!inDateRange(h.changedAt)) continue;
      const by = `${history?.refs.users?.[String(h.changedBy)] ?? 'System'} · ${when(h.changedAt, true)}`;
      if (['verifiedAt', 'mergedFrom', 'mergedInto'].includes(h.propertyKey)) {
        const other = h.newValue as { id?: string; title?: string } | null;
        const text = h.propertyKey === 'verifiedAt' ? (h.newValue ? 'Marked verified' : 'Verification cleared')
          : h.propertyKey === 'mergedFrom' ? `Merged in duplicate “${other?.title ?? ''}”` : `Merged into “${other?.title ?? ''}”`;
        if (timelineTerm && !text.toLowerCase().includes(timelineTerm)) continue;
        entries.push({ key: `h-${h.id}`, at: new Date(h.changedAt).getTime(), kind: 'change', node: (
          <li key={`h-${h.id}`}><span><strong>{text}</strong></span><span className="when">{by}</span></li>
        ) });
        continue;
      }
      const lbl = fieldOf(h.propertyKey)?.label ?? 'Probability';
      const oldTxt = show(fieldOf(h.propertyKey), h.oldValue, allRefs, r);
      const newTxt = show(fieldOf(h.propertyKey), h.newValue, allRefs, r);
      if (timelineTerm && !`${lbl} ${oldTxt} ${newTxt}`.toLowerCase().includes(timelineTerm)) continue;
      entries.push({ key: `h-${h.id}`, at: new Date(h.changedAt).getTime(), kind: 'change', node: (
        <li key={`h-${h.id}`}>
          <span>{lbl}: <span className="muted">{oldTxt}</span> → <strong>{newTxt}</strong></span>
          <span className="when">{history?.refs.users?.[String(h.changedBy)] ?? 'System'} · {when(h.changedAt, true)}{SOURCE[h.changeSource] ? ` · ${SOURCE[h.changeSource]}` : ''}</span>
        </li>
      ) });
    }
  }
  entries.sort((x, y) => y.at - x.at);
  const counts = { note: 0, call: 0, meeting: 0, email: 0, whatsapp: 0, linkedin: 0 } as Record<ActivityType, number>;
  for (const a of activities) counts[a.type]++;

  return (
    <>
      <div className="record-head">
        <div className="stack-sm">
          <Link className="back-link" href={`/records/${slug}`}><Icon name="chevronLeft" size={14} />{o.plural}</Link>
          <div className="record-title">
            {data.title && ['contact','school_branch','school_group'].includes(o.key)
              ? <Monogram name={data.title} />
              : <span className="record-icon" aria-hidden><Icon name={OBJECT_ICON[o.key]!} size={20} /></span>}
            <div>
              <h1>{data.title || 'Untitled'}</h1>
              <div className="record-meta">
                <span>{o.singular}</span>
                {o.key === 'contact' && <ContactChannels record={r} />}
                {o.key === 'contact' && r.lifecycleStage ? <Badge tone={toneFor(String(r.lifecycleStage))}>{String(r.lifecycleStage)}</Badge> : null}
                {o.key === 'contact' && r.leadStatus ? <Badge tone={toneFor(String(r.leadStatus))}>{String(r.leadStatus)}</Badge> : null}
                {o.key === 'lead' && r.status ? <Badge tone={toneFor(String(r.status))}>{LEAD_STATUS[String(r.status)]}</Badge> : null}
                {stageName && <Badge tone={/won/i.test(stageName) ? 'success' : /lost/i.test(stageName) ? 'danger' : 'info'}>{stageName}</Badge>}
                {o.key === 'deal' && r.amount !== null && r.amount !== undefined ? <span>{money(r.amount, String(r.currency ?? 'INR'))}</span> : null}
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
          {o.key === 'contact' && canTask && !isDisqualified && <SendEmailButton target={{ ids: [id] }} size="md" variant="secondary" />}
          {(o.key === 'contact' || o.key === 'lead') && data.can.edit && !isDisqualified && !(o.key === 'lead' && r.convertedDealId) && (
            <Button variant="ghost" onClick={() => setDisqualifyOpen(true)}>Disqualify</Button>
          )}
          {(o.key === 'contact' || o.key === 'lead') && data.can.edit && isDisqualified && (
            <Button variant="secondary" onClick={() => setRequalifyOpen(true)}>Requalify</Button>
          )}
          {data.can.edit && !editing && <Button icon="edit" onClick={() => setEditing(true)}>Edit</Button>}
          {data.can.delete && <Button variant="ghost" icon="trash" onClick={async () => {
            if (!(await confirm({ title: `Delete this ${o.singular.toLowerCase()}?`, body: 'It goes to the recycle bin. An admin can restore it, with its history, for 90 days.', confirm: 'Move to recycle bin', danger: true }))) return;
            try {
              try { await api('DELETE', `/records/${slug}/${id}`); }
              catch (e) {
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
      {o.key === 'deal' && <StagePath pipelineId={String(r.pipelineId ?? '')} stageId={String(r.stageId ?? '')} />}
      {error && <Alert onRetry={load}>{error}</Alert>}
      {isDisqualified && (
        <Alert tone="warning">
          <span>
            <strong>Disqualified</strong>
            {r.disqualifyReason ? ` — ${String(r.disqualifyReason)}` : ''}
            {r.disqualifiedBy || r.disqualifiedAt ? ` (${r.disqualifiedBy ? `by ${data.refs.users?.[String(r.disqualifiedBy)] ?? 'user'}` : ''}${r.disqualifiedAt ? ` on ${when(r.disqualifiedAt, true)}` : ''})` : ''}.
            {' '}Automated lifecycle updates and outreach emails are paused until requalified.
          </span>
        </Alert>
      )}

      <div className="three">
        <Card title="About" label="Properties">
          {editing ? (
            <RecordForm fields={fields} initial={r} refs={data.refs} mode="edit" isAdmin={admin} onCancel={() => setEditing(false)}
              onSubmit={async (changes) => { if (Object.keys(changes).length) { await api('PATCH', `/records/${slug}/${id}`, changes, r.updatedAt ? { 'if-match': String(r.updatedAt) } : undefined); toast('Changes saved.'); } setEditing(false); await load(); }} />
          ) : (
            <dl className="props">
              {shownFields.map((f) => { const v = show(f, valueOf(r, f.name), data.refs, r); return <div key={f.name}><dt>{f.label}</dt><dd className={v === '—' ? 'empty-value' : undefined}>{v}</dd></div>; })}
              {o.key === 'contact' && <div><dt>Last activity</dt><dd className={!r.lastActivityAt ? 'empty-value' : undefined}>{r.lastActivityAt ? when(r.lastActivityAt, true) : '—'}</dd></div>}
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

          <div className="section-title">
            <h2>Activity {activities.length > 0 && <span className="muted">({([['note', 'note'], ['call', 'call'], ['meeting', 'meeting'], ['email', 'email'], ['whatsapp', 'WhatsApp'], ['linkedin', 'LinkedIn']] as [ActivityType, string][])
              .filter(([k]) => counts[k]).map(([k, l]) => `${counts[k]} ${l}${counts[k] > 1 && k !== 'whatsapp' && k !== 'linkedin' ? 's' : ''}`).join(', ')})</span>}</h2>
            {o.key === 'contact' && (
              <label className="cf-check small">
                <input type="checkbox" checked={includeLinked} onChange={(e) => setIncludeLinked(e.target.checked)} />
                <span>Include leads &amp; deals</span>
              </label>
            )}
          </div>
          {canTask && <LogActivity recordType={slug} recordId={id} onLogged={load} />}
          <div className="segmented timeline-filter" role="group" aria-label="Show in timeline">
            {FILTERS.map(([k, label]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>)}
          </div>
          <div className="toolbar" style={{ marginTop: 8, marginBottom: 8 }}>
            <input
              className="input compact grow"
              type="search"
              placeholder="Search notes, calls, changes…"
              aria-label="Search timeline"
              value={timelineSearch}
              onChange={(e) => setTimelineSearch(e.target.value)}
            />
            {filter !== 'changes' && (
              <>
                <ColoredSelect className="input compact" aria-label="Direction" value={timelineDirection} onChange={(e) => setTimelineDirection(e.target.value)}>
                  <option value="">Any direction</option>
                  <option value="outbound">Outbound</option>
                  <option value="inbound">Inbound</option>
                </ColoredSelect>
                <ColoredSelect className="input compact" aria-label="Outcome" value={timelineOutcome} onChange={(e) => setTimelineOutcome(e.target.value)}>
                  <option value="">Any outcome</option>
                  {(filter === 'whatsapp' ? Object.entries(WHATSAPP_STATUS) : filter === 'linkedin' ? Object.entries(LINKEDIN_STATUS)
                    : [...Object.entries(CALL_OUTCOME), ['bounced', 'Bounced'] as [string, string], ...(filter === 'all' ? [...Object.entries(WHATSAPP_STATUS), ...Object.entries(LINKEDIN_STATUS)].filter(([k], i, arr) => arr.findIndex(([x]) => x === k) === i && !(k in CALL_OUTCOME)) : [])])
                    .map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </ColoredSelect>
              </>
            )}
            {actorOptions.length > 0 && (
              <ColoredSelect className="input compact" aria-label="Logged by user" value={timelineActor} onChange={(e) => setTimelineActor(e.target.value)}>
                <option value="">Anyone</option>
                {actorOptions.map(([uid, uname]) => <option key={uid} value={uid}>{uname}</option>)}
              </ColoredSelect>
            )}
            <input className="input compact" type="date" aria-label="From date" title="From date" value={timelineFrom} onChange={(e) => setTimelineFrom(e.target.value)} />
            <input className="input compact" type="date" aria-label="To date" title="To date" value={timelineTo} onChange={(e) => setTimelineTo(e.target.value)} />
            {timelineFiltered && (
              <button
                type="button"
                className="link-btn small"
                onClick={() => { setTimelineSearch(''); setTimelineDirection(''); setTimelineOutcome(''); setTimelineActor(''); setTimelineFrom(''); setTimelineTo(''); }}
              >
                Clear
              </button>
            )}
          </div>
          <ol className="timeline">
            {entries.map((e) => e.node)}
            {entries.length === 0 && (
              <li>
                <span className="muted">
                  {timelineFiltered
                    ? 'No timeline entries match those filters.'
                    : filter === 'all'
                      ? 'Nothing logged yet, and no changes since it was created.'
                      : filter === 'changes'
                        ? 'No changes since it was created.'
                        : `No ${FILTERS.find(([k]) => k === filter)![1].toLowerCase()} logged yet.`}
                </span>
              </li>
            )}
          </ol>
        </Card>

        <div className="stack">
          {o.key === 'contact' && <ContactQuality id={id} record={r} users={data.refs.users ?? {}} canEdit={data.can.edit} onChange={load} />}
          {o.key === 'contact' && !isDisqualified && <OutreachPanel id={id} record={r} canLog={canTask} onLogged={load} />}
          {o.key === 'deal' && <DealLineItems dealId={id} canEdit={data.can.edit} onChanged={load} />}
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
      </div>

      {disqualifyOpen && (
        <DisqualifyDialog
          singular={o.singular}
          slug={slug}
          id={id}
          onClose={() => setDisqualifyOpen(false)}
          onDone={async () => { setDisqualifyOpen(false); toast(`${o.singular} disqualified.`); await load(); }}
        />
      )}
      {requalifyOpen && (
        <RequalifyDialog
          objectKey={o.key}
          singular={o.singular}
          slug={slug}
          id={id}
          onClose={() => setRequalifyOpen(false)}
          onDone={async () => { setRequalifyOpen(false); toast(`${o.singular} requalified.`); await load(); }}
        />
      )}
    </>
  );
}

function DisqualifyDialog({ singular, slug, id, onClose, onDone }: { singular: string; slug: string; id: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('POST', `/records/${slug}/${id}/disqualify`, { reason });
      await onDone();
    } catch (x) {
      setError((x as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Disqualify ${singular.toLowerCase()}`} description="Automated lifecycle updates and outreach emails will stop for this record until it is requalified." onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field"><span>Reason<span className="req">*</span></span><input className="input" required maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: Not a fit, invalid contact, opted out" autoFocus /></label>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions"><Button variant="danger" loading={busy}>Disqualify</Button><Button type="button" onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}

function RequalifyDialog({ objectKey, singular, slug, id, onClose, onDone }: { objectKey: string; singular: string; slug: string; id: string; onClose: () => void; onDone: () => Promise<void> }) {
  const choices = objectKey === 'lead' ? ['new', 'attempting', 'connected'] : CONTACT_DISPOSITIONS.filter((x) => x !== 'Disqualified');
  const [status, setStatus] = useState(choices[0]!);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('POST', `/records/${slug}/${id}/requalify`, { status });
      await onDone();
    } catch (x) {
      setError((x as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Requalify ${singular.toLowerCase()}`} description="Clears the active disqualification status while preserving full history." onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>New {objectKey === 'lead' ? 'status' : 'disposition'}</span>
          <ColoredSelect className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
            {choices.map((c) => <option key={c} value={c}>{objectKey === 'lead' ? LEAD_STATUS[c] : c}</option>)}
          </ColoredSelect>
        </label>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions"><Button variant="primary" loading={busy}>Requalify</Button><Button type="button" onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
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
      <ColoredSelect className="input" aria-label="Link label" value={typeId} onChange={(e) => { setTypeId(e.target.value); setToId(null); }}>
        <option value="">Choose a label…</option>
        {types.map((t) => <option key={t.id} value={t.id}>{t.label} ({byKey(t.toType)?.singular.toLowerCase()})</option>)}
      </ColoredSelect>
      {type && <RefPicker key={type.id} objectKey={type.toType} value={toId} onChange={(id) => setToId(id)} />}
      {err && <p role="alert" className="error">{err}</p>}
      <div><Button size="sm" icon="link" disabled={!typeId || !toId}>Link</Button></div>
    </form>
  );
}

/** Where a deal sits in its pipeline: the open stages as a path, with the outcome at the end. */
function StagePath({ pipelineId, stageId }: { pipelineId: string; stageId: string }) {
  const lk = useLookups();
  const p = lk?.pipelines.find((x) => x.id === pipelineId);
  if (!p) return null;
  const stages = [...p.stages].sort((a, b) => a.position - b.position);
  const open = stages.filter((s) => s.state === 'open');
  const current = stages.find((s) => s.id === stageId);
  const idx = current?.state === 'open' ? open.findIndex((s) => s.id === stageId) : current ? open.length : -1;
  return (
    <ol className="stage-path" aria-label={`${p.name} pipeline: ${current?.name ?? 'no stage'}`}>
      {open.map((s, i) => (
        <li key={s.id} className={i < idx ? 'done' : i === idx ? 'current' : undefined} aria-current={i === idx ? 'step' : undefined}>
          <span className="sp-dot" aria-hidden>{i < idx ? <Icon name="check" size={11} /> : i + 1}</span><span className="sp-name">{s.name}</span><span className="sp-prob">{s.probability}%</span>
        </li>
      ))}
      <li className={`outcome${current?.state === 'won' ? ' won' : current?.state === 'lost' ? ' lost' : ''}`} aria-current={current && current.state !== 'open' ? 'step' : undefined}>
        <span className="sp-dot" aria-hidden><Icon name={current?.state === 'lost' ? 'x' : 'star'} size={11} /></span>
        <span className="sp-name">{current && current.state !== 'open' ? current.name : 'Won or lost'}</span>
      </li>
    </ol>
  );
}
