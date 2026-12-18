'use client';
import { ColoredSelect } from '@/components/colored-select';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { LINKEDIN_STATUS, WHATSAPP_STATUS, CALL_OUTCOME } from '@/components/activities';
import { BarList, SplitBar } from '@/components/dashboard';
import { Icon, type IconName } from '@/components/icons';
import { isAdminRole, useLookups, useMe } from '@/components/lookups';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { api, qs } from '@/lib/client';
import { when } from '@/lib/objects';

interface Summary {
  range: { from: string | null; to: string | null };
  contacts: { total: number; verified: number; unverified: number; incomplete: number; linkedin: number; duplicates: number; duplicateGroups: number };
  lifecycle: { key: string | null; count: number }[];
  dispositions: { key: string | null; count: number }[];
  outreach: {
    email: { sent: number; failed: number; replied: number; bounced: number; logged: number };
    whatsapp: { total: number; byStatus: Record<string, number> };
    linkedin: { total: number; byStatus: Record<string, number>; profiles: number };
    calls: { total: number; byOutcome: Record<string, number> };
  };
  followUps: { open: number; overdue: number };
  imports: { imports: number; failedImports: number; failedRows: number; duplicateRows: number };
}
interface Fix { id: string; title: string; updatedAt: string; changes: Record<string, string>; reasons: string[]; flags: string[] }
interface DupContact { id: string; title: string; email: string | null; mobile: string | null; ownerId: string | null; lifecycleStage: string | null; leadStatus: string | null; createdAt: string; verification: string }
type Tab = 'overview' | 'cleaning' | 'duplicates';

const n = (v: number) => v.toLocaleString('en-IN');
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

export default function DataQuality() {
  const me = useMe();
  const [tab, setTab] = useState<Tab>('overview');
  const admin = isAdminRole(me?.role);
  return (
    <>
      <PageHeader title="Data quality & outreach" description="How complete, verified and duplicate-free the contacts are, and what outreach has happened on each channel. Every number is live and limited to the contacts you can see." />
      <div className="tabs" role="tablist" aria-label="Data quality">
        {([['overview', 'Overview', 'board'], ['cleaning', 'Cleaning queue', 'edit'], ['duplicates', 'Duplicates', 'group']] as [Tab, string, IconName][]).map(([k, l, i]) => (
          <button key={k} role="tab" aria-selected={tab === k} className="tab" onClick={() => setTab(k)}><Icon name={i} size={14} />{l}</button>
        ))}
        {admin && <Link className="tab" href="/settings/hygiene"><Icon name="shield" size={14} />Database health</Link>}
      </div>
      {tab === 'overview' && <Overview />}
      {tab === 'cleaning' && <Cleaning />}
      {tab === 'duplicates' && <Duplicates admin={admin} />}
    </>
  );
}

function Overview() {
  const lk = useLookups();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [channel, setChannel] = useState('');
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError(''); setS(null);
    try { setS(await api<Summary>('GET', `/quality/summary?${qs({ from, to, ownerId, channel })}`)); } catch (e) { setError((e as Error).message); }
  }, [from, to, ownerId, channel]);
  useEffect(() => { load(); }, [load]);

  const exportCsv = () => {
    if (!s) return;
    const rows: (string | number)[][] = [['Section', 'Measure', 'Value'],
      ['Filters', 'From', from || 'All time'], ['Filters', 'To', to || 'Today'], ['Filters', 'Owner', lk?.users.find((u) => u.id === ownerId)?.name ?? 'Everyone'], ['Filters', 'Channel', channel || 'All'],
      ['Contacts', 'Total', s.contacts.total], ['Contacts', 'Verified', s.contacts.verified], ['Contacts', 'Unverified', s.contacts.unverified], ['Contacts', 'Incomplete', s.contacts.incomplete],
      ['Contacts', 'In duplicate groups', s.contacts.duplicates], ['Contacts', 'With LinkedIn profile', s.contacts.linkedin],
      ...s.lifecycle.map((r) => ['Lifecycle stage', r.key ?? 'Not set', r.count]), ...s.dispositions.map((r) => ['Disposition', r.key ?? 'Not set', r.count]),
      ['Email', 'Sent', s.outreach.email.sent], ['Email', 'Replied', s.outreach.email.replied], ['Email', 'Bounced', s.outreach.email.bounced], ['Email', 'Not sent', s.outreach.email.failed],
      ...Object.entries(s.outreach.whatsapp.byStatus).map(([k, v]) => ['WhatsApp', WHATSAPP_STATUS[k] ?? k, v]),
      ...Object.entries(s.outreach.linkedin.byStatus).map(([k, v]) => ['LinkedIn', LINKEDIN_STATUS[k] ?? k, v]),
      ...Object.entries(s.outreach.calls.byOutcome).map(([k, v]) => ['Calls', CALL_OUTCOME[k] ?? k, v]),
      ['Follow-ups', 'Open', s.followUps.open], ['Follow-ups', 'Overdue', s.followUps.overdue],
      ['Imports', 'Imports', s.imports.imports], ['Imports', 'Failed imports', s.imports.failedImports], ['Imports', 'Failed rows', s.imports.failedRows], ['Imports', 'Duplicate rows', s.imports.duplicateRows]];
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = `data-quality-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };

  const c = s?.contacts;
  return (
    <>
      <Card flush label="Filters">
        <div className="filter-bar">
          <label className="inline-field">From<input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" /></label>
          <label className="inline-field">To<input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" /></label>
          <ColoredSelect className="input" aria-label="Owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}><option value="">Every owner</option>{lk?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</ColoredSelect>
          <ColoredSelect className="input" aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">Every channel</option><option value="call">Calls</option><option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="linkedin">LinkedIn</option></ColoredSelect>
          <span className="topbar-spacer" />
          <Button size="sm" icon="download" onClick={exportCsv} disabled={!s}>Export CSV</Button>
        </div>
        <p className="muted small pad-x">Dates apply to when contacts were created and when outreach happened. Follow-ups are always the ones open now.</p>
      </Card>
      {error && <Alert onRetry={load}>{error}</Alert>}

      <div className="metrics dq-metrics">
        <Stat icon="contact" label="Total contacts" value={c ? n(c.total) : null} href="/records/contacts" />
        <Stat icon="badge" label="Verified" value={c ? n(c.verified) : null} sub={c ? pct(c.verified, c.total) : ''} tone="ok" />
        <Stat icon="alert" label="Unverified" value={c ? n(c.unverified) : null} sub="Complete, not yet checked" tone="warn" />
        <Stat icon="x" label="Incomplete" value={c ? n(c.incomplete) : null} sub="Something missing" tone="bad" />
        <Stat icon="group" label="Possible duplicates" value={c ? n(c.duplicates) : null} sub={c ? `${n(c.duplicateGroups)} groups` : ''} />
        <Stat icon="tasks" label="Pending follow-ups" value={s ? n(s.followUps.open) : null} sub={s ? `${n(s.followUps.overdue)} overdue` : ''} href="/tasks" tone={s?.followUps.overdue ? 'bad' : undefined} />
        <Stat icon="upload" label="Failed imports" value={s ? n(s.imports.failedImports) : null} sub={s ? `${n(s.imports.failedRows)} failed rows · ${n(s.imports.duplicateRows)} duplicates` : ''} href="/import" />
      </div>

      <div className="widgets">
        <Card title="Verification">{c ? <SplitBar parts={[
          { key: 'v', label: 'Verified', value: c.verified, color: 'var(--c2)' }, { key: 'u', label: 'Unverified', value: c.unverified, color: 'var(--c4)' }, { key: 'i', label: 'Incomplete', value: c.incomplete, color: 'var(--danger)' },
        ]} /> : <Skeleton height={120} />}</Card>
        <Card title="Leads by lifecycle stage">{s ? <BarList rows={s.lifecycle.map((r) => ({ key: r.key ?? 'none', label: r.key ?? 'Not set', value: r.count, href: r.key ? `/records/contacts?lifecycleStage=${encodeURIComponent(r.key)}` : undefined }))} /> : <Skeleton height={160} />}</Card>
        <Card title="Leads by disposition">{s ? (s.dispositions.length ? <BarList rows={s.dispositions.slice(0, 10).map((r) => ({ key: r.key ?? 'none', label: r.key ?? 'Not set', value: r.count, href: r.key ? `/records/contacts?leadStatus=${encodeURIComponent(r.key)}` : undefined }))} color="var(--c3)" /> : <EmptyState icon="contact" title="No contacts" />) : <Skeleton height={160} />}</Card>
        <Card title="Email">{s ? <Kv rows={[['Sent', s.outreach.email.sent], ['Replied', s.outreach.email.replied], ['Reply rate', pct(s.outreach.email.replied, s.outreach.email.sent)], ['Bounced', s.outreach.email.bounced], ['Not sent', s.outreach.email.failed]]} /> : <Skeleton height={140} />}</Card>
        <Card title="WhatsApp" actions={<span className="muted small">{s ? `${n(s.outreach.whatsapp.total)} logged` : ''}</span>}>{s ? <Kv rows={Object.entries(s.outreach.whatsapp.byStatus).map(([k, v]) => [WHATSAPP_STATUS[k] ?? k, v])} /> : <Skeleton height={140} />}</Card>
        <Card title="LinkedIn" actions={<span className="muted small">{s ? `${n(s.outreach.linkedin.profiles)} profiles on file` : ''}</span>}>{s ? <Kv rows={Object.entries(s.outreach.linkedin.byStatus).map(([k, v]) => [LINKEDIN_STATUS[k] ?? k, v])} /> : <Skeleton height={140} />}</Card>
      </div>
    </>
  );
}

function Stat({ icon, label, value, sub, href, tone }: { icon: IconName; label: string; value: string | null; sub?: string; href?: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const body = (<><span className="metric-top"><span className="metric-label">{label}</span><span className="metric-icon"><Icon name={icon} size={16} /></span></span>
    <span className="metric-row"><span className="metric-value">{value ?? <Skeleton width={60} height={28} />}</span></span><span className="metric-sub">{sub}</span></>);
  return href ? <Link className={`metric${tone ? ` tone-${tone}` : ''}`} href={href}>{body}</Link> : <div className={`metric${tone ? ` tone-${tone}` : ''}`}>{body}</div>;
}
function Kv({ rows }: { rows: [string, number | string][] }) {
  return <dl className="kv">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{typeof v === 'number' ? n(v) : v}</dd></div>)}</dl>;
}

function Cleaning() {
  const { toast } = useFeedback();
  const [rows, setRows] = useState<Fix[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async (off = 0) => {
    setError(''); setRows(null);
    try { const r = await api<{ rows: Fix[]; nextOffset: number | null }>('GET', `/quality/cleaning?${qs({ limit: 50, offset: off })}`); setRows(r.rows); setNext(r.nextOffset); setOffset(off); setPicked(new Set(r.rows.filter((x) => Object.keys(x.changes).length).map((x) => x.id))); }
    catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(0); }, [load]);
  const fixable = rows?.filter((x) => Object.keys(x.changes).length) ?? [];
  const apply = async () => {
    const fixes = fixable.filter((x) => picked.has(x.id)).map((x) => ({ id: x.id, changes: x.changes, updatedAt: x.updatedAt }));
    if (!fixes.length) return;
    setBusy(true);
    try {
      const r = await api<{ applied: number; failed: number; results: { id: string; ok: boolean; error?: string }[] }>('POST', '/quality/cleaning/apply', { fixes });
      toast(`${n(r.applied)} fixed${r.failed ? `, ${n(r.failed)} not changed (edited by someone since, or refused by a rule)` : ''}. Every change is in each record's history.`, r.failed ? 'info' : 'success');
      await load(offset);
    } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
  };
  return (
    <Card flush label="Cleaning queue">
      <div className="card-head pad-head">
        <div><h2>Proposed fixes</h2><p className="muted small">Nothing changes until you apply. Fixes go through the normal edit rules and are written to each record&apos;s history. Flags need a person to decide.</p></div>
        <Button variant="primary" icon="check" loading={busy} disabled={!fixable.some((x) => picked.has(x.id))} onClick={apply}>Apply {n(fixable.filter((x) => picked.has(x.id)).length)} selected</Button>
      </div>
      {error && <div className="pad"><Alert onRetry={() => load(offset)}>{error}</Alert></div>}
      {!rows && <div className="pad stack-sm">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} height={18} />)}</div>}
      {rows && rows.length === 0 && <EmptyState icon="check" title="Nothing to clean here">Names, dispositions, emails and phone numbers look consistent.</EmptyState>}
      {rows && rows.length > 0 && (
        <div className="table-wrap"><table>
          <thead><tr><th className="check"><input type="checkbox" aria-label="Select all fixes" checked={fixable.length > 0 && fixable.every((x) => picked.has(x.id))} onChange={(e) => setPicked(e.target.checked ? new Set(fixable.map((x) => x.id)) : new Set())} /></th><th>Contact</th><th>Proposed fix</th><th>Needs a person</th></tr></thead>
          <tbody>{rows.map((x) => (
            <tr key={x.id}>
              <td className="check">{Object.keys(x.changes).length > 0 && <input type="checkbox" aria-label={`Apply fix for ${x.title}`} checked={picked.has(x.id)} onChange={(e) => { const p = new Set(picked); if (e.target.checked) p.add(x.id); else p.delete(x.id); setPicked(p); }} />}</td>
              <td><Link className="row-title" href={`/records/contacts/${x.id}`}>{x.title || 'Unnamed contact'}</Link></td>
              <td className="wrap">{x.reasons.length ? x.reasons.map((r) => <div key={r} className="small">{r}</div>) : <span className="muted">—</span>}</td>
              <td className="wrap">{x.flags.length ? x.flags.map((f) => <div key={f}><Badge tone="warning">{f}</Badge></div>) : <span className="muted">—</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {rows && (offset > 0 || next !== null) && (
        <div className="table-foot"><span>Showing contacts that need attention</span><span className="pager">
          <Button size="sm" disabled={offset === 0} onClick={() => load(0)}>Start again</Button>
          <Button size="sm" disabled={next === null} onClick={() => next !== null && load(next)}>Next 50</Button>
        </span></div>
      )}
    </Card>
  );
}

function Duplicates({ admin }: { admin: boolean }) {
  const lk = useLookups();
  const { toast, confirm } = useFeedback();
  const [groups, setGroups] = useState<{ reason: string; contacts: DupContact[] }[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError(''); setGroups(null);
    try { setGroups((await api<{ groups: { reason: string; contacts: DupContact[] }[] }>('GET', '/quality/duplicates?limit=50')).groups); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const users = Object.fromEntries((lk?.users ?? []).map((u) => [u.id, u.name]));
  const merge = async (keep: DupContact, other: DupContact) => {
    if (!(await confirm({ title: `Merge “${other.title}” into “${keep.title}”?`, body: `Empty fields on “${keep.title}” are filled from the other contact, and its leads, deals, activities, emails and WhatsApp history move across. “${other.title}” goes to the recycle bin, where an admin can restore it.`, confirm: 'Merge contacts' }))) return;
    try { await api('POST', '/quality/merge', { keepId: keep.id, mergeId: other.id }); toast('Contacts merged.', 'success'); await load(); }
    catch (e) { toast((e as Error).message, 'danger'); }
  };
  return (
    <div className="stack">
      {error && <Alert onRetry={load}>{error}</Alert>}
      {!admin && <Alert tone="info">Only a CRM admin can merge contacts. You can open each record to check it.</Alert>}
      {!groups && <Card><div className="stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={18} />)}</div></Card>}
      {groups && groups.length === 0 && <Card><EmptyState icon="check" title="No likely duplicates">No two contacts share a phone number or the same name at the same school.</EmptyState></Card>}
      {groups?.map((g) => (
        <Card key={g.contacts.map((c) => c.id).join()} flush title={g.reason} label={`Duplicate group: ${g.reason}`}>
          <div className="table-wrap"><table>
            <thead><tr><th>Contact</th><th>Email</th><th>Mobile</th><th>Owner</th><th>Stage · disposition</th><th>Created</th><th>Check</th>{admin && <th />}</tr></thead>
            <tbody>{g.contacts.map((c, i) => (
              <tr key={c.id}>
                <td><Link className="row-title" href={`/records/contacts/${c.id}`}>{c.title || 'Unnamed contact'}</Link>{i === 0 && <> <Badge>Oldest</Badge></>}</td>
                <td>{c.email ?? '—'}</td><td>{c.mobile ?? '—'}</td><td>{c.ownerId ? users[c.ownerId] ?? '' : '—'}</td>
                <td>{[c.lifecycleStage, c.leadStatus].filter(Boolean).join(' · ') || '—'}</td><td>{when(c.createdAt)}</td>
                <td><Badge tone={c.verification === 'verified' ? 'success' : c.verification === 'unverified' ? 'warning' : 'danger'}>{c.verification}</Badge></td>
                {admin && <td>{i > 0 && <Button size="sm" onClick={() => merge(g.contacts[0]!, c)}>Merge into oldest</Button>}</td>}
              </tr>
            ))}</tbody>
          </table></div>
        </Card>
      ))}
    </div>
  );
}
