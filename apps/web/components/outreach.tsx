'use client';
// The contact page's data-quality and outreach panels: the eight verification checks with "Mark verified", the latest
// interaction, and one place to reach the contact by email, WhatsApp (click-to-chat, then logged) or LinkedIn (by hand,
// then logged). Everything logged lands on the contact's timeline with who did it and when.
import { ColoredSelect } from '@/components/colored-select';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { when, type Row } from '@/lib/objects';
import { LINKEDIN_STATUS, LogActivity, outcomeLabel, WHATSAPP_STATUS } from './activities';
import { Icon } from './icons';
import { SendEmailButton } from './send-email-button';
import { Badge, Button, Card, useFeedback } from './ui';

const CHECKS: [string, string][] = [
  ['name', 'Contact name'], ['email', 'Email address'], ['phone', 'Phone number'], ['company', 'School (company)'],
  ['source', 'Lead source'], ['owner', 'Assigned owner'], ['lifecycle', 'Lifecycle stage'], ['disposition', 'Disposition'],
];
const PHONE_OK = /^\+\d{10,15}$/;
const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const has = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== '';

/** Same rules as the server (packages/db/src/quality.ts): nothing missing is assumed to be correct. */
export function missingChecks(c: Row): string[] {
  const out: string[] = [];
  if (!has(c.firstName) && !has(c.lastName)) out.push('name');
  if (!has(c.email) || !EMAIL_OK.test(String(c.email))) out.push('email');
  if (!(has(c.mobile) && PHONE_OK.test(String(c.mobile))) && !(has(c.phone) && PHONE_OK.test(String(c.phone)))) out.push('phone');
  if (!has(c.primaryBranchId)) out.push('company');
  if (!has(c.originalSource)) out.push('source');
  if (!has(c.ownerId)) out.push('owner');
  if (!has(c.lifecycleStage)) out.push('lifecycle');
  if (!has(c.leadStatus)) out.push('disposition');
  return out;
}
export const verificationStatus = (c: Row) => (missingChecks(c).length ? 'incomplete' : c.verifiedAt ? 'verified' : 'unverified');
export const VERIFY_LABEL = { verified: 'Verified', unverified: 'Unverified', incomplete: 'Incomplete' } as const;
export const VERIFY_TONE = { verified: 'success', unverified: 'warning', incomplete: 'danger' } as const;
const CHANNEL: Record<string, string> = { call: 'Call', email: 'Email', whatsapp: 'WhatsApp', linkedin: 'LinkedIn', meeting: 'Meeting' };

/** Verification checklist and the latest interaction, for one contact. */
export function ContactQuality({ id, record, users, canEdit, onChange }: { id: string; record: Row; users: Record<string, string>; canEdit: boolean; onChange: () => void }) {
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  const missing = missingChecks(record);
  const status = verificationStatus(record);
  const confirmChannel = async (channel: string, value: string) => {
    setBusy(true);
    try {
      await api('POST', `/quality/verify-channel/${id}`, { channel, value });
      toast('Disposition changed to Verified.', 'success');
      onChange();
    } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
  };
  const channels = [
    ['email', 'Email', record.email],
    ['whatsapp', 'WhatsApp', record.whatsappConsent !== 'opted_out' && (record.mobile || record.phone)],
    ['linkedin', 'LinkedIn', record.linkedinUrl],
  ] as const;
  const setVerified = async (verified: boolean) => {
    setBusy(true);
    try { await api('POST', `/quality/verify/${id}`, { verified }); toast(verified ? 'Contact marked verified.' : 'Verification cleared.', 'success'); onChange(); }
    catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
  };
  return (
    <Card title="Data quality" actions={<Badge tone={VERIFY_TONE[status]}>{VERIFY_LABEL[status]}</Badge>}>
      {canEdit && /^new$|^$/i.test(String(record.leadStatus ?? '')) && !['Opportunity', 'Customer', 'Other'].includes(String(record.lifecycleStage)) && channels.some(c => c[2]) && (
        <div>
          <p className="small">Confirm a channel you’ve checked to move this contact to Verified.</p>
          {channels.map(([key, label, value]) => value ? <Button key={key} size="sm" loading={busy} onClick={() => confirmChannel(key, String(value))}>Confirm {label}</Button> : null)}
        </div>
      )}
      <ul className="checklist" aria-label="Verification checks">
        {CHECKS.map(([k, label]) => {
          const ok = !missing.includes(k);
          return <li key={k} className={ok ? 'ok' : 'missing'}><span className="ck" aria-hidden><Icon name={ok ? 'check' : 'x'} size={11} /></span>{label}<span className="sr-only">{ok ? ' present' : ' missing'}</span></li>;
        })}
      </ul>
      {status === 'verified' && <p className="muted small">Verified by {users[String(record.verifiedBy)] ?? 'a colleague'} on {when(record.verifiedAt, true)}. Changing a checked field clears this.</p>}
      {status === 'incomplete' && <p className="muted small">Fill in the missing items, then mark it verified.</p>}
      {canEdit && status === 'unverified' && <Button size="sm" variant="primary" icon="badge" loading={busy} onClick={() => setVerified(true)}>Mark verified</Button>}
      {canEdit && status === 'verified' && <Button size="sm" variant="ghost" loading={busy} onClick={() => setVerified(false)}>Clear verification</Button>}
      <div className="last-touch">
        <span className="muted small">Latest interaction</span>
        {record.lastChannel ? (
          <span><strong>{CHANNEL[String(record.lastChannel)] ?? String(record.lastChannel)}</strong>{record.lastDisposition ? ` · ${outcomeLabel(String(record.lastChannel), String(record.lastDisposition)).replace(/_/g, ' ')}` : ''} · {when(record.lastActivityAt, true)}</span>
        ) : <span className="muted">None logged yet</span>}
      </div>
    </Card>
  );
}

interface Template { id: string; name: string; body: string }
/** Digits for wa.me: Indian 10-digit numbers get 91; stored numbers are already +<country><number>. */
const waNumber = (r: Row) => {
  const digits = String(r.mobile || r.phone || '').replace(/[^\d]/g, '');
  return digits.length === 10 ? '91' + digits : digits;
};

// Visible tabs receive a signal only. Each tab reloads its own permitted records.
export function useEmailRefresh(enabled: boolean, pending: boolean, refresh: () => Promise<void>) {
  useEffect(() => {
    if (!enabled) return;
    const update = () => {
      if (document.visibilityState === 'visible') void refresh().catch(() => { /* retain current rows until the next refresh */ });
    };
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('revhub-email-results');
    if (channel) channel.onmessage = update;
    document.addEventListener('visibilitychange', update);
    // A background worker can finish a queued batch after the send page closes.
    const timer = pending ? window.setInterval(update, 15000) : undefined;
    return () => {
      channel?.close();
      document.removeEventListener('visibilitychange', update);
      window.clearInterval(timer);
    };
  }, [enabled, pending, refresh]);
}

export function ContactChannels({ record, showEmail = true }: { record: Row; showEmail?: boolean }) {
  const phone = waNumber(record);
  const profile = String(record.linkedinUrl ?? '');
  const channels = [
    { title: 'WhatsApp', url: record.whatsappConsent !== 'opted_out' && /^[1-9]\d{7,14}$/.test(phone) ? `https://wa.me/${phone}` : '',
      hint: record.whatsappConsent === 'opted_out' ? 'Opted out of WhatsApp' : 'Add a mobile number in Edit',
      icon: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1.3-4a9 9 0 1 1 3 3z" fill="none" stroke="currentColor" strokeWidth="2"/><path fill="currentColor" d="M8 7q1-1 2 1l1 2-1.2 1.4q1 2 3.4 3l1.3-1.4 2.8 1.3q.5 3-3.2 2.6C10 16 5 10 8 7Z"/></svg> },
    { title: 'LinkedIn', url: /^https:\/\/(www\.)?linkedin\.com\/(in|company|pub)\//i.test(profile) ? profile : '',
      hint: 'Add a LinkedIn profile in Edit',
      icon: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="4" fill="currentColor"/><circle cx="7" cy="7" r="1.6" fill="white"/><path fill="white" d="M5.6 10h2.8v8H5.6zM10.5 10h2.7v1.1c1.6-2.5 5.4-1.8 5.4 1.9v5h-2.8v-4.4c0-2.3-2.6-2.3-2.6 0V18h-2.7z"/></svg> },
  ];
  const status = String(record.emailDisposition ?? '');
  return <span className="rh-channels" onClick={e => e.stopPropagation()}>
    {channels.map(c => c.url
      ? <a key={c.title} data-channel={c.title} href={c.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${c.title}`} title={`Open ${c.title}`}>{c.icon}</a>
      : <span key={c.title} role="img" aria-label={c.hint} title={c.hint}>{c.icon}</span>)}
    {showEmail && status && <span title={'Email disposition: ' + status} className="rh-mail-status" data-state={status}><Icon name="mail" size={13} />{status}</span>}
  </span>;
}

/** Email, WhatsApp and LinkedIn for one contact. No message is sent without the rep pressing send in that app. */
export function OutreachPanel({ id, record, canLog, onLogged }: { id: string; record: Row; canLog: boolean; onLogged: () => void }) {
  const { toast } = useFeedback();
  const [tab, setTab] = useState<'email' | 'whatsapp' | 'linkedin'>('whatsapp');
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [text, setText] = useState('');
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const number = waNumber(record);
  const optedOut = record.whatsappConsent === 'opted_out';

  useEffect(() => { if (tab === 'whatsapp' && !templates) api<Template[]>('GET', '/email-templates').then(setTemplates).catch(() => setTemplates([])); }, [tab, templates]);
  const useTemplate = async (tid: string) => {
    setTemplateId(tid);
    const tpl = templates?.find((x) => x.id === tid);
    if (!tpl) return;
    try { const r = await api<{ text: string }>('POST', '/email-templates/preview', { subject: tpl.name, body: tpl.body, contactId: id }); setText(r.text); }
    catch (e) { toast((e as Error).message, 'danger'); }
  };
  const logWhatsApp = async (outcome: string) => {
    setBusy(true);
    try {
      await api('POST', '/activities', { type: 'whatsapp', recordType: 'contacts', recordId: id, outcome, direction: 'outbound', body: text || null, subject: templates?.find((x) => x.id === templateId)?.name ?? null });
      toast(`WhatsApp logged as ${WHATSAPP_STATUS[outcome]!.toLowerCase()}.`, 'success'); setOpened(false); setText(''); setTemplateId(''); onLogged();
    } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
  };

  return (
    <Card title="Outreach" label="Outreach">
      <div className="segmented" role="group" aria-label="Channel">
        {(['email', 'whatsapp', 'linkedin'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}><Icon name={k === 'email' ? 'mail' : k === 'whatsapp' ? 'chat' : 'network'} size={14} />{k === 'email' ? 'Email' : k === 'whatsapp' ? 'WhatsApp' : 'LinkedIn'}</button>
        ))}
      </div>

      {tab === 'email' && (
        <div className="stack-sm outreach-body">
          <p className="muted small">Sends from your connected mailbox with a template. Sent, bounced and replied are tracked on the timeline.</p>
          {record.email ? <div><SendEmailButton target={{ ids: [id] }} size="sm" /></div> : <p className="error small">This contact has no email address.</p>}
        </div>
      )}

      {tab === 'whatsapp' && (
        <div className="stack-sm outreach-body">
          {optedOut ? <p className="error small">This contact opted out of WhatsApp. Do not message them.</p>
            : !number ? <p className="error small">Add a mobile number to message on WhatsApp.</p>
            : (
              <>
                <ColoredSelect className="input compact" aria-label="Message template" value={templateId} onChange={(e) => useTemplate(e.target.value)}>
                  <option value="">Write a message, or start from a template…</option>
                  {templates?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </ColoredSelect>
                <textarea className="input" rows={4} aria-label="WhatsApp message" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Hello ${String(record.firstName ?? '')}, …`} maxLength={4000} />
                <div className="toolbar">
                  <a className="btn btn-primary btn-sm" href={`https://wa.me/${number}${text ? `?text=${encodeURIComponent(text)}` : ''}`} target="_blank" rel="noreferrer noopener" onClick={() => setOpened(true)}>
                    <Icon name="chat" size={14} />Open in WhatsApp
                  </a>
                  <span className="muted small">You press send in WhatsApp; then log it here.</span>
                </div>
                {opened && canLog && (
                  <div className="log-after" role="group" aria-label="Log this WhatsApp message">
                    <span className="small">Did it go?</span>
                    <Button size="sm" loading={busy} onClick={() => logWhatsApp('sent')}>Log as sent</Button>
                    <Button size="sm" variant="ghost" onClick={() => setOpened(false)}>Not sent</Button>
                  </div>
                )}
              </>
            )}
          {canLog && <details className="more-log"><summary>Log a delivery, read or reply</summary><LogActivity recordType="contacts" recordId={id} onLogged={onLogged} initialType="whatsapp" /></details>}
        </div>
      )}

      {tab === 'linkedin' && (
        <div className="stack-sm outreach-body">
          {record.linkedinUrl
            ? <a className="btn btn-secondary btn-sm" href={String(record.linkedinUrl)} target="_blank" rel="noreferrer noopener"><Icon name="network" size={14} />Open LinkedIn profile</a>
            : <p className="muted small">No LinkedIn profile yet. Add it under About (Edit).</p>}
          <p className="muted small">Connect and message on LinkedIn yourself, then record each step: {Object.values(LINKEDIN_STATUS).slice(0, 3).join(', ').toLowerCase()}…</p>
          {canLog && <LogActivity recordType="contacts" recordId={id} onLogged={onLogged} initialType="linkedin" />}
        </div>
      )}
    </Card>
  );
}
