'use client';
// Notes, calls and meetings logged on a record: the "Log activity" form and one entry in the record's timeline.
// Times are entered and shown in India time, like tasks.
import { ColoredSelect } from '@/components/colored-select';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/client';
import { when } from '@/lib/objects';
import { Icon, type IconName } from './icons';
import { Badge, Button, useFeedback, type Tone } from './ui';

/** What people log by hand. Emails are logged by Rev Hub when it sends one or picks up a reply. */
export type LoggableType = 'note' | 'call' | 'meeting' | 'whatsapp' | 'linkedin';
export type ActivityType = LoggableType | 'email';
export interface EmailDetails { from: string | null; fromName: string | null; to: string | null; bounced: boolean; batchId: string | null }
export interface Activity {
  id: string; type: ActivityType; email?: EmailDetails; subject: string | null; body: string | null; occurredAt: string | null;
  direction: string | null; outcome: string | null; durationMinutes: number | null; location: string | null;
  createdBy: string | null; createdByName: string | null; createdAt: string; updatedAt: string; edited: boolean;
  linkedFrom?: { objectType: string; recordId: string; title: string } | null;
  can: { edit: boolean; delete: boolean };
}

export const ACTIVITY_LABEL: Record<ActivityType, string> = { note: 'Note', call: 'Call', meeting: 'Meeting', email: 'Email', whatsapp: 'WhatsApp', linkedin: 'LinkedIn' };
export const ACTIVITY_ICON: Record<ActivityType, IconName> = { note: 'note', call: 'phone', meeting: 'calendar', email: 'mail', whatsapp: 'chat', linkedin: 'network' };
const LOGGABLE: LoggableType[] = ['note', 'call', 'meeting', 'whatsapp', 'linkedin'];
/** WhatsApp is sent with click-to-chat (no paid API), so the rep records how far each message got. */
export const WHATSAPP_STATUS: Record<string, string> = {
  sent: 'Sent', delivered: 'Delivered', read: 'Read', replied_interested: 'Replied: interested', replied_not_interested: 'Replied: not interested',
  no_response: 'No response', wrong_number: 'Wrong number', opted_out: 'Opted out',
};
/** LinkedIn is worked by hand (no automated messaging or scraping): each step is recorded here. */
export const LINKEDIN_STATUS: Record<string, string> = {
  connection_sent: 'Connection request sent', connected: 'Connected', message_sent: 'Message sent', replied_interested: 'Replied: interested',
  replied_not_interested: 'Replied: not interested', no_response: 'No response', profile_not_found: 'Profile not found',
};
const STATUS_TONE: Record<string, Tone> = {
  sent: 'neutral', delivered: 'info', read: 'info', replied_interested: 'success', replied_not_interested: 'warning', no_response: 'warning', wrong_number: 'danger', opted_out: 'danger',
  connection_sent: 'neutral', connected: 'info', message_sent: 'neutral', profile_not_found: 'danger',
};
export const outcomeLabel = (type: string, outcome: string | null) => !outcome ? '' : type === 'whatsapp' ? WHATSAPP_STATUS[outcome] ?? outcome : type === 'linkedin' ? LINKEDIN_STATUS[outcome] ?? outcome : type === 'call' ? CALL_OUTCOME[outcome] ?? outcome : outcome;
export const CALL_OUTCOME: Record<string, string> = {
  connected: 'Connected', no_answer: 'No answer', busy: 'Busy', left_voicemail: 'Left a voicemail', wrong_number: 'Wrong number', call_back_later: 'Asked to call back',
};
const OUTCOME_TONE: Record<string, Tone> = { connected: 'success', no_answer: 'warning', busy: 'warning', left_voicemail: 'neutral', wrong_number: 'danger', call_back_later: 'info' };

/** Date and time fields for a moment, in India time. */
function istParts(v: string | Date | null) {
  const d = v ? new Date(v) : new Date();
  const ist = new Date(d.getTime() + 330 * 60_000).toISOString();
  return { date: ist.slice(0, 10), time: ist.slice(11, 16) };
}
const fromIst = (date: string, time: string) => (date ? new Date(`${date}T${time || '00:00'}:00+05:30`).toISOString() : null);

function minutes(n: number | null) {
  if (n === null) return '';
  if (n < 60) return `${n} min`;
  return `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}`;
}

/** The fields for one type, filled from an existing entry when editing. */
function Fields({ type, initial, autoFocus }: { type: LoggableType; initial?: Activity; autoFocus?: boolean }) {
  const at = istParts(initial?.occurredAt ?? null);
  const time = (
    <>
      <input className="input compact" type="date" name="date" aria-label={type === 'meeting' ? 'Meeting date' : 'Date'} defaultValue={at.date} required />
      <input className="input compact" type="time" name="time" aria-label={type === 'meeting' ? 'Start time' : 'Time'} defaultValue={at.time} required />
    </>
  );
  const duration = <input className="input compact duration" type="number" name="durationMinutes" min={0} max={1440} step={1} inputMode="numeric" placeholder="Minutes" aria-label="Duration in minutes" defaultValue={initial?.durationMinutes ?? ''} />;
  if (type === 'note') return (
    <>
      <textarea className="input" name="body" required maxLength={20000} rows={3} autoFocus={autoFocus} aria-label="Note" placeholder="What did you learn? e.g. The principal wants a demo after the exams" defaultValue={initial?.body ?? ''} />
      <div className="toolbar">{time}</div>
    </>
  );
  if (type === 'whatsapp' || type === 'linkedin') {
    const list = type === 'whatsapp' ? WHATSAPP_STATUS : LINKEDIN_STATUS;
    return (
      <>
        <div className="toolbar">
          <ColoredSelect className="input compact" name="outcome" required aria-label={`${ACTIVITY_LABEL[type]} status`} defaultValue={initial?.outcome ?? ''} autoFocus={autoFocus}>
            <option value="" disabled>Status</option>
            {Object.entries(list).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </ColoredSelect>
          <ColoredSelect className="input compact" name="direction" aria-label="Direction" defaultValue={initial?.direction ?? 'outbound'}>
            <option value="outbound">We sent it</option><option value="inbound">They sent it</option>
          </ColoredSelect>
          {time}
        </div>
        <textarea className="input" name="body" maxLength={20000} rows={2} aria-label={type === 'whatsapp' ? 'Message' : 'Message or note'} placeholder={type === 'whatsapp' ? 'The message, or what they replied (optional)' : 'Connection note, message or reply (optional)'} defaultValue={initial?.body ?? ''} />
      </>
    );
  }
  if (type === 'call') return (
    <>
      <div className="toolbar">
        <ColoredSelect className="input compact" name="outcome" required aria-label="How the call went" defaultValue={initial?.outcome ?? ''} autoFocus={autoFocus}>
          <option value="" disabled>How did it go?</option>
          {Object.entries(CALL_OUTCOME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </ColoredSelect>
        <ColoredSelect className="input compact" name="direction" aria-label="Direction" defaultValue={initial?.direction ?? 'outbound'}>
          <option value="outbound">Outgoing</option><option value="inbound">Incoming</option>
        </ColoredSelect>
        {duration}
        {time}
      </div>
      <textarea className="input" name="body" maxLength={20000} rows={2} aria-label="Call notes" placeholder="What was said (optional)" defaultValue={initial?.body ?? ''} />
    </>
  );
  return (
    <>
      <input className="input" name="subject" required maxLength={500} autoFocus={autoFocus} aria-label="Meeting title" placeholder="Meeting title, e.g. Demo for the academic team" defaultValue={initial?.subject ?? ''} />
      <div className="toolbar">
        {time}
        {duration}
        <input className="input compact place" name="location" maxLength={500} aria-label="Place or link" placeholder="Place or meeting link" defaultValue={initial?.location ?? ''} />
      </div>
      <textarea className="input" name="body" maxLength={20000} rows={2} aria-label="Meeting notes" placeholder="Agenda or what was agreed (optional)" defaultValue={initial?.body ?? ''} />
    </>
  );
}

function readForm(type: LoggableType, f: FormData) {
  const str = (k: string) => (f.has(k) ? String(f.get(k) ?? '') : undefined);
  const out: Record<string, unknown> = { body: str('body') ?? null, occurredAt: fromIst(String(f.get('date') || ''), String(f.get('time') || '')) };
  if (type === 'call') Object.assign(out, { outcome: str('outcome') || null, direction: str('direction'), durationMinutes: str('durationMinutes') || null });
  if (type === 'whatsapp' || type === 'linkedin') Object.assign(out, { outcome: str('outcome') || null, direction: str('direction') });
  if (type === 'meeting') Object.assign(out, { subject: str('subject'), location: str('location') || null, durationMinutes: str('durationMinutes') || null });
  return out;
}

/** "Log activity" form on a record: pick note, call, meeting, WhatsApp or LinkedIn, fill in, save. */
export function LogActivity({ recordType, recordId, onLogged, initialType }: { recordType: string; recordId: string; onLogged: () => void; initialType?: LoggableType }) {
  const { toast } = useFeedback();
  const [type, setType] = useState<LoggableType>(initialType ?? 'note');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0); // remounts the fields after a save so the time resets to now
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setError('');
    setBusy(true);
    try {
      await api('POST', '/activities', { type, recordType, recordId, ...readForm(type, new FormData(e.currentTarget)) });
      toast(`${ACTIVITY_LABEL[type]} logged.`); setRound((r) => r + 1); onLogged();
    } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="log-activity" onSubmit={submit} aria-label="Log activity">
      <div className="segmented" role="group" aria-label="What to log">
        {LOGGABLE.map((k) => (
          <button key={k} type="button" aria-pressed={type === k} onClick={() => { setType(k); setError(''); }}>
            <Icon name={ACTIVITY_ICON[k]} size={14} />{ACTIVITY_LABEL[k]}
          </button>
        ))}
      </div>
      <Fields key={`${type}-${round}`} type={type} />
      {error && <p role="alert" className="error">{error}</p>}
      <div><Button size="sm" variant="primary" icon="plus" loading={busy}>Log {type === 'whatsapp' || type === 'linkedin' ? ACTIVITY_LABEL[type] : ACTIVITY_LABEL[type].toLowerCase()}</Button></div>
    </form>
  );
}

/** An email Rev Hub sent, or a reply it picked up: who it was between, the subject, and the text (folded when long). */
function EmailItem({ activity: a, onChange }: { activity: Activity; onChange: () => void }) {
  const { toast, confirm } = useFeedback();
  const [open, setOpen] = useState(false);
  const inbound = a.direction === 'inbound';
  const e = a.email;
  const long = (a.body?.length ?? 0) > 280 || (a.body?.split('\n').length ?? 0) > 5;
  return (
    <li className={`activity activity-email${inbound ? ' activity-email-in' : ''}`}>
      <span className="activity-icon" aria-hidden><Icon name="mail" size={14} /></span>
      <div className="activity-main">
        <div className="activity-head">
          <strong>{inbound ? 'Reply received' : 'Email sent'}</strong>
          {e?.bounced && <Badge tone="danger">Bounced</Badge>}
          {a.linkedFrom && <Badge>{a.linkedFrom.objectType === 'lead' ? `Lead: ${a.linkedFrom.title}` : `Deal: ${a.linkedFrom.title}`}</Badge>}
          {a.can.delete && (
            <span className="activity-actions">
              <button type="button" className="link-btn danger" aria-label="Remove this email from the timeline" onClick={async () => {
                if (!(await confirm({ title: 'Remove this email from the timeline?', body: 'It is removed for everyone. The email itself stays in the mailbox.', confirm: 'Remove', danger: true }))) return;
                try { await api('DELETE', `/activities/${a.id}`); toast('Email removed from the timeline.'); onChange(); }
                catch (x) { toast((x as Error).message, 'danger'); }
              }}>Remove</button>
            </span>
          )}
        </div>
        <div className="activity-facts">
          <span>{inbound ? `From ${e?.fromName ? `${e.fromName} <${e?.from}>` : e?.from ?? 'unknown'}` : `To ${e?.to ?? 'unknown'}, from ${e?.from ?? 'unknown'}`}</span>
        </div>
        {a.subject && <p className="activity-subject">{a.subject}</p>}
        {a.body && <p className={`activity-body${long && !open ? ' folded' : ''}`}>{a.body}</p>}
        {long && <button type="button" className="link-btn activity-more" onClick={() => setOpen((v) => !v)}>{open ? 'Show less' : 'Show the whole email'}</button>}
        <span className="when">{inbound ? 'Picked up from the mailbox' : `Sent by ${a.createdByName ?? 'Rev Hub'}`} · {when(a.occurredAt, true)}</span>
      </div>
    </li>
  );
}

/** One logged note, call or meeting in the timeline, with edit and delete for its author and admins. */
export function ActivityItem({ activity: a, onChange }: { activity: Activity; onChange: () => void }) {
  if (a.type === 'email') return <EmailItem activity={a} onChange={onChange} />;
  return <LoggedItem activity={a} type={a.type} onChange={onChange} />;
}

function LoggedItem({ activity: a, type, onChange }: { activity: Activity; type: LoggableType; onChange: () => void }) {
  const { toast, confirm } = useFeedback();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const future = a.type === 'meeting' && a.occurredAt && new Date(a.occurredAt).getTime() > Date.now();

  if (editing) return (
    <li className={`activity activity-${a.type}`}>
      <span className="activity-icon" aria-hidden><Icon name={ACTIVITY_ICON[a.type]} size={14} /></span>
      <form className="log-activity activity-edit" aria-label={`Edit ${ACTIVITY_LABEL[a.type].toLowerCase()}`} onSubmit={async (e) => {
        e.preventDefault(); setError(''); setBusy(true);
        try { await api('PATCH', `/activities/${a.id}`, readForm(type, new FormData(e.currentTarget))); toast('Changes saved.'); setEditing(false); onChange(); }
        catch (x) { setError((x as Error).message); } finally { setBusy(false); }
      }}>
        <Fields type={type} initial={a} autoFocus />
        {error && <p role="alert" className="error">{error}</p>}
        <div className="toolbar"><Button size="sm" variant="primary" loading={busy}>Save</Button><Button size="sm" type="button" variant="ghost" onClick={() => { setEditing(false); setError(''); }}>Cancel</Button></div>
      </form>
    </li>
  );

  return (
    <li className={`activity activity-${a.type}`}>
      <span className="activity-icon" aria-hidden><Icon name={ACTIVITY_ICON[a.type]} size={14} /></span>
      <div className="activity-main">
        <div className="activity-head">
          <strong>{a.type === 'meeting' ? a.subject : a.type === 'call' ? `${a.direction === 'inbound' ? 'Incoming' : 'Outgoing'} call`
            : a.type === 'whatsapp' ? (a.direction === 'inbound' ? 'WhatsApp from them' : 'WhatsApp message') : a.type === 'linkedin' ? (a.direction === 'inbound' ? 'LinkedIn: from them' : 'LinkedIn outreach') : 'Note'}</strong>
          {a.type === 'call' && a.outcome && <Badge tone={OUTCOME_TONE[a.outcome] ?? 'neutral'}>{CALL_OUTCOME[a.outcome] ?? a.outcome}</Badge>}
          {(a.type === 'whatsapp' || a.type === 'linkedin') && a.outcome && <Badge tone={STATUS_TONE[a.outcome] ?? 'neutral'}>{outcomeLabel(a.type, a.outcome)}</Badge>}
          {future && <Badge tone="info">Upcoming</Badge>}
          {a.linkedFrom && <Badge>{a.linkedFrom.objectType === 'lead' ? `Lead: ${a.linkedFrom.title}` : `Deal: ${a.linkedFrom.title}`}</Badge>}
          {(a.can.edit || a.can.delete) && (
            <span className="activity-actions">
              {a.can.edit && <button type="button" className="link-btn" onClick={() => setEditing(true)} aria-label={`Edit this ${ACTIVITY_LABEL[a.type].toLowerCase()}`}>Edit</button>}
              {a.can.delete && <button type="button" className="link-btn danger" aria-label={`Delete this ${ACTIVITY_LABEL[a.type].toLowerCase()}`} onClick={async () => {
                if (!(await confirm({ title: `Delete this ${ACTIVITY_LABEL[a.type].toLowerCase()}?`, body: 'It is removed from the timeline for everyone.', confirm: 'Delete', danger: true }))) return;
                try { await api('DELETE', `/activities/${a.id}`); toast(`${ACTIVITY_LABEL[a.type]} deleted.`); onChange(); }
                catch (x) { toast((x as Error).message, 'danger'); }
              }}>Delete</button>}
            </span>
          )}
        </div>
        {(a.durationMinutes !== null || a.location) && (
          <div className="activity-facts">
            {a.durationMinutes !== null && <span>{minutes(a.durationMinutes)}</span>}
            {a.location && <span>{/^https?:\/\//i.test(a.location) ? <a href={a.location} target="_blank" rel="noreferrer noopener">{a.location}</a> : a.location}</span>}
          </div>
        )}
        {a.body && <p className="activity-body">{a.body}</p>}
        <span className="when">{a.createdByName ?? 'Someone'} · {when(a.occurredAt, true)}{a.edited ? ' · edited' : ''}</span>
      </div>
    </li>
  );
}
