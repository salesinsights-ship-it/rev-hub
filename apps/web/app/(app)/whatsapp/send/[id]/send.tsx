'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { WhatsAppBubble } from '@/components/whatsapp-bubble';
import { Alert, Badge, Button, ButtonLink, Card, EmptyState, PageHeader, Skeleton, useFeedback, type Tone } from '@/components/ui';
import { api, ApiError } from '@/lib/client';
import { n, plural, type EmailTemplate, type RenderedEmail } from '@/lib/email';
import { when } from '@/lib/objects';
import { prettyPhone, WA_SKIP_LABEL, WA_STATUS_LABEL, type WaBatch, type WaNext, type WaRecipient, type WaSender, type WaSkipReason, type WaSummary } from '@/lib/whatsapp';
import '@/components/email.css';
import '@/components/whatsapp.css';

/** A WhatsApp send: choose the template and number, see exactly who gets it, then send one by one from the phone. */
export function WhatsAppSendPage({ id }: { id: string }) {
  const [batch, setBatch] = useState<WaBatch | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api<WaBatch>('GET', `/whatsapp/batches/${id}`).then(setBatch).catch((e) => setError((e as Error).message)), [id]);
  useEffect(() => { load(); }, [load]);
  if (error) return <Alert>{error}</Alert>;
  if (!batch) return <div className="stack-sm"><Skeleton width="40%" height={28} /><Skeleton height={240} /></div>;
  if (batch.status === 'draft') return <Compose batch={batch} onStarted={load} />;
  return <Progress batch={batch} reload={load} />;
}

/** The warning shown wherever someone's own WhatsApp is used. */
export function PhoneRisk() {
  return (
    <div className="wa-risk" role="note">
      <Icon name="alert" size={18} />
      <div>
        <strong>This uses your own WhatsApp number.</strong>
        WhatsApp bans personal numbers that message many people who don’t know them, often for good. Rev Hub never sends for you: it opens WhatsApp with the message typed in, and you press Send yourself, one person at a time.
        <ul>
          <li>Message people who expect to hear from Suraasa, and say who you are.</li>
          <li>Stop if people block you or don’t reply. Mark anyone who says no, so nobody messages them again.</li>
          <li>For larger sends, use a WhatsApp Business number once it is set up.</li>
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- before starting

function Compose({ batch, onStarted }: { batch: WaBatch; onStarted: () => void }) {
  const { confirm, toast } = useFeedback();
  const [templates, setTemplates] = useState<EmailTemplate[] | null>(null);
  const [senders, setSenders] = useState<WaSender[] | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [senderId, setSenderId] = useState('');
  const [summary, setSummary] = useState<WaSummary | null>(null);
  const [previewFor, setPreviewFor] = useState('');
  const [preview, setPreview] = useState<RenderedEmail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    api<EmailTemplate[]>('GET', '/email-templates?channel=whatsapp').then((l) => { setTemplates(l); if (l.length === 1) setTemplateId(l[0].id); }).catch((e) => setError((e as Error).message));
    api<WaSender[]>('GET', '/whatsapp/senders').then((l) => { setSenders(l); const ready = l.filter((s) => s.status === 'active'); if (ready.length) setSenderId(ready[0].id); }).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    setSummary(null);
    api<WaSummary>('POST', `/whatsapp/batches/${batch.id}/summary`).then((s) => {
      setSummary(s);
      setPreviewFor((cur) => (s.sample.some((x) => x.contactId === cur && x.status === 'queued') ? cur : s.sample.find((x) => x.status === 'queued')?.contactId ?? ''));
    }).catch((e) => setError((e as Error).message));
  }, [batch.id, round]);
  useEffect(() => {
    if (!templateId) { setPreview(null); return; }
    api<RenderedEmail>('POST', `/whatsapp/batches/${batch.id}/preview`, { templateId, contactId: previewFor || undefined }).then(setPreview).catch(() => setPreview(null));
  }, [batch.id, templateId, previewFor]);

  const ready = senders?.filter((s) => s.status === 'active') ?? [];
  const sender = senders?.find((s) => s.id === senderId);
  const room = sender ? Math.max(sender.dailyLimit - sender.sentLast24h, 0) : 0;
  const willSend = summary?.willSend ?? 0;
  const days = sender && willSend > room ? Math.ceil((willSend - room) / sender.dailyLimit) : 0;
  const skippedTotal = summary ? Object.values(summary.skipped).reduce((a, b) => a + b, 0) : 0;
  const tpl = templates?.find((t) => t.id === templateId);
  const who = summary?.sample.find((x) => x.contactId === previewFor);

  const start = async () => {
    if (!summary || !sender || !tpl) return;
    const ok = await confirm({
      title: `Start sending ${plural(willSend, 'WhatsApp message')}?`,
      body: (
        <div className="stack-sm">
          <p>Template: <strong>{tpl.name}</strong>, from <strong>{sender.label}</strong> ({prettyPhone(sender.phone)}).</p>
          <p>Next, Rev Hub shows you one contact at a time. For each, it opens WhatsApp with the message typed in. You press Send in WhatsApp, then come back and mark it sent. Each one is logged on the contact’s timeline.</p>
          {days > 0 && <p>This phone can open {n(sender.dailyLimit)} chats a day, so this send takes about {plural(days + 1, 'day')}. You can stop at any time.</p>}
        </div>
      ),
      confirm: 'Start',
    });
    if (!ok) return;
    setBusy(true); setError('');
    try {
      await api('POST', `/whatsapp/batches/${batch.id}/start`, { templateId, senderId, expectedCount: willSend });
      toast('Ready. Send the first message.');
      onStarted();
    } catch (x) {
      setError(x instanceof ApiError ? x.message : 'Something went wrong');
      if (x instanceof ApiError && x.status === 409) setRound((r) => r + 1);
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader back={{ href: '/records/contacts', label: 'Contacts' }} title="Send a WhatsApp message"
        description={`To the ${plural(batch.selected, 'contact')} you selected. Check the numbers and the preview before you start.`} />
      {error && <Alert>{error}</Alert>}
      <div className="em-send">
        <div className="stack">
          <Card title="1. What to send">
            {!templates ? <Skeleton height={34} /> : templates.length === 0 ? (
              <EmptyState icon="chat" title="No WhatsApp templates yet" action={<ButtonLink size="sm" icon="plus" href="/whatsapp/templates/new">New template</ButtonLink>}>Make a template first, then come back to this page.</EmptyState>
            ) : (
              <label className="field"><span>Template</span>
                <select className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">Choose a template…</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <span className="hint"><Link href="/whatsapp/templates" target="_blank">Manage templates</Link> (opens in a new tab)</span>
              </label>
            )}
          </Card>

          <Card title="2. Send from">
            {!senders ? <Skeleton height={34} /> : ready.length === 0 ? (
              <Alert tone="warning">No WhatsApp number is set up yet. Add your phone under <Link href="/whatsapp/numbers">WhatsApp numbers</Link>, then come back.</Alert>
            ) : (
              <div className="stack-sm">
                <div className="em-accounts" role="radiogroup" aria-label="Send from">
                  {ready.map((s) => {
                    const left = Math.max(s.dailyLimit - s.sentLast24h, 0);
                    return (
                      <label key={s.id} className={`em-account${s.id === senderId ? ' on' : ''}`}>
                        <input type="radio" name="sender" checked={s.id === senderId} onChange={() => setSenderId(s.id)} />
                        <span className="em-account-main"><strong>{s.label}</strong><span>{prettyPhone(s.phone)} · {s.kind === 'phone' ? 'your own WhatsApp, sent by hand' : 'WhatsApp Business'}</span></span>
                        <span className="em-account-meta">{n(left)} of {n(s.dailyLimit)} left today</span>
                      </label>
                    );
                  })}
                </div>
                {sender?.kind === 'phone' && <PhoneRisk />}
              </div>
            )}
          </Card>

          <Card title="3. Who gets it">
            {!summary ? <div className="stack-sm"><Skeleton width="50%" height={32} /><Skeleton /><Skeleton /></div> : (
              <div className="stack">
                <div className="em-big">
                  <strong>{n(willSend)}</strong>
                  <span>{willSend === 1 ? 'message' : 'messages'}<br /><small>to {plural(willSend, 'different mobile number')}, from {plural(summary.selected, 'selected contact')}</small></span>
                </div>
                {skippedTotal > 0 && (
                  <div className="em-skips">
                    <p className="muted">{plural(skippedTotal, 'contact')} will not get this message:</p>
                    <ul>
                      {(Object.keys(summary.skipped) as WaSkipReason[]).filter((k) => summary.skipped[k] > 0).map((k) => (
                        <li key={k}><span>{WA_SKIP_LABEL[k]}</span><strong>{n(summary.skipped[k])}</strong></li>
                      ))}
                    </ul>
                    {summary.skipped.same_number > 0 && <p className="hint">Contacts who share a mobile (a school office number, for example) get one message between them.</p>}
                    <p className="hint"><a href={`/api/whatsapp/batches/${batch.id}/left-out.csv`} download>Download the list of contacts left out</a>, with their numbers and the reason, to fix them.</p>
                  </div>
                )}
                {sender && days > 0 && (
                  <Alert tone="info">{sender.label} can open {n(sender.dailyLimit)} chats a day, so {n(room)} can go today and the rest over the next {plural(days, 'day')}. Come back to this send from WhatsApp sends to carry on.</Alert>
                )}
              </div>
            )}
          </Card>
        </div>

        <aside className="em-preview" aria-label="Preview">
          <label className="field"><span>Preview as</span>
            <select className="input" value={previewFor} onChange={(e) => setPreviewFor(e.target.value)} disabled={!summary}>
              {summary?.sample.filter((x) => x.status === 'queued').map((x) => <option key={x.contactId} value={x.contactId}>{x.name || 'No name'} ({prettyPhone(x.phone)})</option>)}
            </select>
          </label>
          {preview && preview.emptyFields.length > 0 && <Alert tone="warning">This contact has no {preview.emptyFields.join(', ').replace(/_/g, ' ')}, so that part is left blank.</Alert>}
          <WhatsAppBubble text={preview?.text ?? ''} to={who ? prettyPhone(who.phone) : null} from={sender ? prettyPhone(sender.phone) : null} />
          <Button variant="primary" icon="chat" loading={busy} disabled={!summary || !sender || !tpl || willSend === 0} onClick={start}>
            {willSend > 0 ? `Start sending ${plural(willSend, 'message')}` : 'Nobody to send to'}
          </Button>
        </aside>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- sending from a phone, one at a time

function Queue({ batch, onChange }: { batch: WaBatch; onChange: () => void }) {
  const { toast, confirm } = useFeedback();
  const [next, setNext] = useState<WaNext | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [opened, setOpened] = useState(false);
  const load = useCallback(() => api<WaNext>('GET', `/whatsapp/batches/${batch.id}/next`).then((x) => { setNext(x); setOpened(!!x.item?.opened); }).catch((e) => setError((e as Error).message)), [batch.id]);
  useEffect(() => { load(); }, [load]);

  if (error) return <Alert onRetry={() => { setError(''); load(); }}>{error}</Alert>;
  if (!next) return <Card><Skeleton height={200} /></Card>;
  if (next.done || !next.item) return null;
  const it = next.item;
  const limitReached = next.roomToday <= 0 && !it.opened;

  const outcome = async (o: 'sent' | 'skip' | 'not_on_whatsapp' | 'opted_out') => {
    if (o === 'opted_out' && !(await confirm({ title: `${it.name} does not want WhatsApp messages?`, body: `Nobody will message ${prettyPhone(it.phone)} from Rev Hub again. An admin can undo this.`, confirm: 'Yes, never message them' }))) return;
    setBusy(o);
    try {
      const r = await api<WaNext>('POST', `/whatsapp/batches/${batch.id}/items/${it.id}/outcome`, { outcome: o });
      toast(o === 'sent' ? `Logged on ${it.name}’s timeline.` : o === 'skip' ? 'Skipped.' : 'Noted. That number will be left out from now on.');
      setNext(r); setOpened(false); onChange();
    } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(''); }
  };
  const open = async () => {
    // Open WhatsApp first (a pop-up must start straight from the click), then note it.
    window.open(it.link, '_blank', 'noopener');
    setOpened(true);
    try { await api('POST', `/whatsapp/batches/${batch.id}/items/${it.id}/opened`); } catch (e) { toast((e as Error).message, 'danger'); setOpened(false); load(); }
  };

  return (
    <Card title="Send the next message">
      <div className="wa-queue">
        <div className="stack">
          <div className="wa-left"><span>{plural(next.left, 'message')} to go</span><span>{n(next.roomToday)} of {n(next.dailyLimit)} left today on this phone</span></div>
          <div className="wa-person">
            <strong><Link href={`/records/contacts/${it.contactId}`} target="_blank">{it.name}</Link></strong>
            {(it.designation || it.school) && <span>{[it.designation, it.school].filter(Boolean).join(' · ')}</span>}
            <span className="wa-number">{prettyPhone(it.phone)}</span>
          </div>
          {it.emptyFields.length > 0 && <Alert tone="warning">This contact has no {it.emptyFields.join(', ').replace(/_/g, ' ')}, so that part of the message is blank. You can fix it in WhatsApp before sending.</Alert>}
          {limitReached ? (
            <Alert tone="info">This phone has opened {n(next.dailyLimit)} chats in the last 24 hours, which is its daily limit. Come back tomorrow to carry on; the rest are kept in order.</Alert>
          ) : (
            <ol className="wa-steps">
              <li>
                <Button variant={opened ? 'secondary' : 'primary'} icon="external" onClick={open}>{opened ? 'Open WhatsApp again' : 'Open in WhatsApp'}</Button>
                <span className="hint" style={{ display: 'block', marginTop: 4 }}>Opens WhatsApp on this computer or phone with the message typed in.</span>
              </li>
              <li>Check the message and press <strong>Send</strong> in WhatsApp.</li>
              <li>
                <div className="wa-actions">
                  <Button variant="primary" icon="check" disabled={!opened} loading={busy === 'sent'} onClick={() => outcome('sent')}>I sent it</Button>
                  <Button disabled={!!busy} loading={busy === 'skip'} onClick={() => outcome('skip')}>Skip</Button>
                  <Button variant="ghost" disabled={!!busy} loading={busy === 'not_on_whatsapp'} onClick={() => outcome('not_on_whatsapp')}>Not on WhatsApp</Button>
                  <Button variant="ghost" disabled={!!busy} loading={busy === 'opted_out'} onClick={() => outcome('opted_out')}>They said no</Button>
                </div>
              </li>
            </ol>
          )}
        </div>
        <WhatsAppBubble text={it.text} to={prettyPhone(it.phone)} from={batch.sender ? prettyPhone(batch.sender.phone) : null} />
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- progress

const TONE: Record<string, Tone> = { sent: 'success', failed: 'danger', skipped: 'neutral', queued: 'info', opened: 'info', sending: 'info', cancelled: 'neutral' };
const DELIVERY: Record<string, string> = { delivered: 'Delivered', read: 'Read' };

function Progress({ batch: b, reload }: { batch: WaBatch; reload: () => void }) {
  const { confirm, toast } = useFeedback();
  const [tab, setTab] = useState('');
  const [rows, setRows] = useState<WaRecipient[] | null>(null);
  const loadRows = useCallback(() => api<WaRecipient[]>('GET', `/whatsapp/batches/${b.id}/recipients?${tab ? `status=${tab}&` : ''}limit=200`).then(setRows).catch(() => setRows([])), [b.id, tab]);
  useEffect(() => { loadRows(); }, [loadRows]);
  const c = b.counts;
  const toSend = c.sent + c.failed + c.queued + c.opened + c.sending;
  const done = c.sent + c.failed;
  const pct = toSend ? Math.round((done / toSend) * 100) : 100;
  const phone = b.sender?.kind === 'phone';

  return (
    <>
      <PageHeader back={{ href: '/whatsapp/sent', label: 'WhatsApp sends' }} title={b.templateName ?? 'WhatsApp send'}
        description={`From ${b.sender ? `${b.sender.label} (${prettyPhone(b.sender.phone)})` : 'a removed number'} · started by ${b.createdByName ?? 'someone'} ${when(b.startedAt ?? b.createdAt, true)}`}
        actions={b.canCancel && b.status === 'sending' && <Button variant="danger" onClick={async () => {
          if (!(await confirm({ title: 'Stop this send?', body: `${plural(c.queued + c.opened, 'message')} not sent yet will be dropped. Messages already sent stay on the timeline.`, confirm: 'Stop sending', danger: true }))) return;
          try { await api('POST', `/whatsapp/batches/${b.id}/cancel`); toast('Send stopped.'); reload(); } catch (e) { toast((e as Error).message, 'danger'); }
        }}>Stop sending</Button>} />

      {phone && b.status === 'sending' && b.mine && <Queue batch={b} onChange={() => { reload(); loadRows(); }} />}
      {phone && b.status === 'sending' && !b.mine && <Alert tone="info">{b.createdByName ?? 'Someone'} is sending these from their phone. Only they can carry on with it.</Alert>}

      <Card>
        <div className="stack">
          <div className="em-progress-head">
            <strong>{b.status === 'sending' ? 'In progress' : c.cancelled > 0 && c.queued === 0 && c.sent === 0 ? 'Stopped' : 'Finished'}</strong>
            <span className="muted">{n(done)} of {n(toSend)}</span>
          </div>
          <div className="em-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Sent so far"><span style={{ width: `${pct}%` }} /></div>
          <div className="em-stats">
            <Stat label="Sent" value={c.sent} tone="success" />
            <Stat label="Replied" value={c.replied} tone="brand" />
            <Stat label="To go" value={c.queued + c.opened + c.sending} />
            <Stat label="Not on WhatsApp" value={c.failed} tone={c.failed ? 'danger' : undefined} />
            <Stat label="Skipped" value={c.cancelled} />
            <Stat label="Left out" value={c.skipped} />
          </div>
          {phone && <p className="hint">Replies arrive on your phone. When someone replies, log it on their timeline with <strong>Log activity, WhatsApp</strong>, and it counts here.</p>}
        </div>
      </Card>

      <Card flush label="Recipients">
        <div className="segmented em-tabs" role="group" aria-label="Show">
          {[['', 'All'], ['sent', 'Sent'], ['replied', 'Replied'], ['queued', 'To go'], ['failed', 'Not on WhatsApp'], ['cancelled', 'Skipped'], ['skipped', 'Left out']].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => { setRows(null); setTab(k); }}>{label}</button>
          ))}
        </div>
        {!rows ? <div className="pad stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={28} />)}</div> : rows.length === 0 ? <p className="pad muted">Nobody here.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Contact</th><th>Number</th><th>Status</th><th>When</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.contactId}>
                    <td><Link className="row-title" href={`/records/contacts/${r.contactId}`}>{r.name || 'No name'}</Link></td>
                    <td>{r.phone ? prettyPhone(r.phone) : <span className="muted">none</span>}</td>
                    <td>
                      <Badge tone={r.repliedAt ? 'brand' : TONE[r.status] ?? 'neutral'}>{r.repliedAt ? 'Replied' : (r.status === 'sent' && r.delivery && DELIVERY[r.delivery]) || WA_STATUS_LABEL[r.status] || r.status}</Badge>
                      {r.reason && <span className="muted em-reason">{WA_SKIP_LABEL[r.reason]}</span>}
                      {r.error && r.status !== 'cancelled' && <span className="error em-reason">{r.error}</span>}
                      {r.error && r.status === 'cancelled' && r.error !== 'Skipped' && <span className="muted em-reason">{r.error}</span>}
                    </td>
                    <td className="muted">{r.repliedAt ? when(r.repliedAt, true) : r.sentAt ? when(r.sentAt, true) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 200 && <p className="pad hint">Showing the first 200.</p>}
          </div>
        )}
      </Card>
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: Tone }) {
  return <div className={`em-stat${tone ? ` tone-${tone}` : ''}`}><strong>{n(value)}</strong><span>{label}</span></div>;
}
