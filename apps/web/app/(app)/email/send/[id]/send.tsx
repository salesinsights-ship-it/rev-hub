'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, ButtonLink, Card, EmptyState, PageHeader, Skeleton, useFeedback, type Tone } from '@/components/ui';
import { api, ApiError } from '@/lib/client';
import { when } from '@/lib/objects';
import {
  n, plural, SKIP_LABEL, STATUS_LABEL, type Batch, type BatchSummary, type EmailAccount, type EmailTemplate, type Recipient, type RenderedEmail, type SkipReason,
} from '@/lib/email';
import '@/components/email.css';

/** A bulk send: choose the template and mailbox, see exactly who gets it, send, then watch it go out. */
export function SendPage({ id }: { id: string }) {
  const [batch, setBatch] = useState<Batch | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api<Batch>('GET', `/email/batches/${id}`).then(setBatch).catch((e) => setError((e as Error).message)), [id]);
  useEffect(() => { load(); }, [load]);
  if (error) return <Alert>{error}</Alert>;
  if (!batch) return <div className="stack-sm"><Skeleton width="40%" height={28} /><Skeleton height={240} /></div>;
  if (batch.status === 'draft') return <Compose batch={batch} onStarted={load} />;
  return <Progress initial={batch} />;
}

// ---------------------------------------------------------------- before sending

function Compose({ batch, onStarted }: { batch: Batch; onStarted: () => void }) {
  const { confirm, toast } = useFeedback();
  const [templates, setTemplates] = useState<EmailTemplate[] | null>(null);
  const [accounts, setAccounts] = useState<EmailAccount[] | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [useOther, setUseOther] = useState(false);
  const [summary, setSummary] = useState<BatchSummary | null>(null);
  const [previewFor, setPreviewFor] = useState('');
  const [preview, setPreview] = useState<RenderedEmail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState('');
  const [round, setRound] = useState(0);

  useEffect(() => {
    api<EmailTemplate[]>('GET', '/email-templates').then((l) => { setTemplates(l); if (l.length === 1) setTemplateId(l[0].id); }).catch((e) => setError((e as Error).message));
    api<EmailAccount[]>('GET', '/email/accounts').then((l) => { setAccounts(l); const ready = l.filter((a) => a.status === 'active'); if (ready.length >= 1) setAccountId(ready[0].id); }).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    setSummary(null);
    api<BatchSummary>('POST', `/email/batches/${batch.id}/summary`, { useOtherEmails: useOther }).then((s) => {
      setSummary(s);
      setPreviewFor((cur) => (s.sample.some((x) => x.contactId === cur && x.status === 'queued') ? cur : s.sample.find((x) => x.status === 'queued')?.contactId ?? ''));
    }).catch((e) => setError((e as Error).message));
  }, [batch.id, useOther, round]);
  useEffect(() => {
    if (!templateId) { setPreview(null); return; }
    const who = summary?.sample.find((x) => x.contactId === previewFor);
    api<RenderedEmail>('POST', `/email/batches/${batch.id}/preview`, { templateId, accountId: accountId || undefined, contactId: previewFor || undefined, toEmail: who?.email ?? undefined })
      .then(setPreview).catch(() => setPreview(null));
  }, [batch.id, templateId, accountId, previewFor, summary]);

  const acct = accounts?.find((a) => a.id === accountId);
  const ready = accounts?.filter((a) => a.status === 'active') ?? [];
  const room = acct ? Math.max(acct.dailyLimit - acct.sentLast24h - acct.queued, 0) : 0;
  const willSend = summary?.willSend ?? 0;
  const days = acct && willSend > room ? Math.ceil((willSend - room) / acct.dailyLimit) : 0;
  const skippedTotal = summary ? Object.values(summary.skipped).reduce((a, b) => a + b, 0) : 0;
  const tpl = templates?.find((t) => t.id === templateId);

  const send = async () => {
    if (busy || fileError || !summary || !acct || !tpl) return;
    const ok = await confirm({
      title: `Send ${plural(willSend, 'email')} from ${acct.email}?`,
      body: (
        <div className="stack-sm">
          <p>Template: <strong>{tpl.name}</strong>. Each email is logged on the contact’s timeline.</p>
          {files.length > 0 && <p>Every recipient will get these attachments: <strong>{files.map(f => f.name).join(', ')}</strong></p>}
          {days > 0 ? <p>{n(room)} go out today. The rest go out automatically over the next {plural(days, 'day')}, because this address sends at most {n(acct.dailyLimit)} a day.</p> : <p>They start going out now, a few every second.</p>}
          <p>This cannot be undone once an email has gone, but you can stop the rest at any time.</p>
        </div>
      ),
      confirm: `Send ${plural(willSend, 'email')}`,
    });
    if (!ok) return;
    setBusy(true); setError('');
    try {
      const attachments = await Promise.all(files.map(file => new Promise<{ filename: string; base64: string }>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ filename: file.name, base64: String(reader.result).split(',')[1]! });
        reader.onerror = () => reject(new ApiError(400, 'Could not read the selected file. Choose it again.'));
        reader.readAsDataURL(file);
      })));
      await api('POST', `/email/batches/${batch.id}/start`, { attachments, templateId, accountId, useOtherEmails: useOther, expectedCount: willSend });
      toast('Sending has started.');
      onStarted();
    } catch (x) {
      setError(x instanceof ApiError ? x.message : 'Something went wrong');
      if (x instanceof ApiError && x.status === 409) setRound((r) => r + 1); // show the new numbers
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader back={{ href: '/records/contacts', label: 'Contacts' }} title="Send an email"
        description={`To the ${plural(batch.selected, 'contact')} you selected. Check the numbers and the preview before you send.`} />
      {error && <Alert>{error}</Alert>}
      <div className="em-send">
        <div className="stack">
          <Card title="1. What to send">
            {!templates ? <Skeleton height={34} /> : templates.length === 0 ? (
              <EmptyState icon="mail" title="No email templates yet" action={<ButtonLink size="sm" icon="plus" href="/email/templates/new">New template</ButtonLink>}>Make a template first, then come back to this page.</EmptyState>
            ) : (
              <label className="field"><span>Template</span>
                <select className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">Choose a template…</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <span className="hint"><Link href="/email/templates" target="_blank">Manage templates</Link> (opens in a new tab)</span>
              </label>
            )}
            <div className="rh-files">
              <label className="rh-picker">
                <strong>＋ Attach files</strong>
                <span>PDF, PNG or JPG · Up to 5 files, 2 MB combined</span>
                <input type="file" multiple disabled={busy} accept=".pdf,.jpg,.jpeg,.png" onChange={e => {
                  const next = [...files, ...Array.from(e.target.files ?? [])];
                  e.target.value = '';
                  if (next.length > 5 || next.reduce((n, f) => n + f.size, 0) > 2097152 || next.some(f => !f.size || !/\.(pdf|png|jpe?g)$/i.test(f.name))) {
                    setFileError('Choose up to 5 non-empty PDFs, PNGs or JPEGs, 2 MB total. Files were not added.');
                    return;
                  }
                  setFileError(''); setFiles(next);
                }} />
              </label>
              {fileError && <div role="alert">{fileError} <button type="button" className="link-btn" onClick={() => setFileError('')}>Dismiss</button></div>}
              {files.map((file, i) => <div className="rh-file" key={i}>
                <strong>{file.name}</strong><span>{Math.ceil(file.size / 1024)} KB</span>
                <button type="button" className="link-btn" disabled={busy} aria-label={`Remove ${file.name}`} onClick={() => { setFiles(files.filter((_, j) => j !== i)); setFileError(''); }}>Remove</button>
              </div>)}
              {files.length > 0 && <small>All recipients receive the same files.</small>}
            </div>
          </Card>

          <Card title="2. Send from">
            {!accounts ? <Skeleton height={34} /> : ready.length === 0 ? (
              <Alert tone="warning">No sending address is ready yet. A CRM admin adds the Gmail addresses under <Link href="/settings/email">Settings, Email sending</Link>.</Alert>
            ) : (
              <div className="em-accounts" role="radiogroup" aria-label="Send from">
                {ready.map((a) => {
                  const left = Math.max(a.dailyLimit - a.sentLast24h - a.queued, 0);
                  return (
                    <label key={a.id} className={`em-account${a.id === accountId ? ' on' : ''}`}>
                      <input type="radio" name="account" checked={a.id === accountId} onChange={() => setAccountId(a.id)} />
                      <span className="em-account-main"><strong>{a.displayName}</strong><span>{a.email}</span></span>
                      <span className="em-account-meta">{n(left)} of {n(a.dailyLimit)} left today</span>
                    </label>
                  );
                })}
              </div>
            )}
          </Card>

          <Card title="3. Who gets it">
            {!summary ? <div className="stack-sm"><Skeleton width="50%" height={32} /><Skeleton /><Skeleton /></div> : (
              <div className="stack">
                <div className="em-big">
                  <strong>{n(willSend)}</strong>
                  <span>{willSend === 1 ? 'email will be sent' : 'emails will be sent'}<br /><small>to {plural(willSend, 'different address', 'different addresses')}, from {plural(summary.selected, 'selected contact')}</small></span>
                </div>
                {skippedTotal > 0 && (
                  <div className="em-skips">
                    <p className="muted">{plural(skippedTotal, 'contact')} will not get this email:</p>
                    <ul>
                      {(Object.keys(summary.skipped) as SkipReason[]).filter((k) => summary.skipped[k] > 0).map((k) => (
                        <li key={k}><span>{SKIP_LABEL[k]}</span><strong>{n(summary.skipped[k])}</strong></li>
                      ))}
                    </ul>
                    {summary.skipped.same_address > 0 && <p className="hint">Contacts who share an address (a school office email, for example) get one email between them.</p>}
                  </div>
                )}
                {summary.hasOtherEmailsField && (
                  <label className="cf-check em-other">
                    <input type="checkbox" checked={useOther} onChange={(e) => setUseOther(e.target.checked)} />
                    <span>For contacts with no email of their own, use an address from <strong>Other emails</strong> that nobody else in this send gets{useOther && summary.fromOtherEmails > 0 ? ` (adds ${n(summary.fromOtherEmails)})` : ''}</span>
                  </label>
                )}
                {acct && days > 0 && (
                  <Alert tone="info">{acct.email} sends at most {n(acct.dailyLimit)} emails a day, so {n(room)} go out today and the rest over the next {plural(days, 'day')}, automatically. This protects the mailbox from being blocked by Google.</Alert>
                )}
              </div>
            )}
          </Card>
        </div>

        <aside className="em-preview" aria-label="Preview">
          <label className="field"><span>Preview as</span>
            <select className="input" value={previewFor} onChange={(e) => setPreviewFor(e.target.value)} disabled={!summary}>
              {summary?.sample.filter((x) => x.status === 'queued').map((x) => <option key={x.contactId} value={x.contactId}>{x.name || 'No name'} ({x.email})</option>)}
            </select>
          </label>
          {preview && preview.emptyFields.length > 0 && <Alert tone="warning">This contact has no {preview.emptyFields.join(', ').replace(/_/g, ' ')}, so that part is left blank.</Alert>}
          <div className="em-mail">
            <div className="em-mail-head">
              <span>From {acct ? `${acct.displayName} <${acct.email}>` : '…'}</span>
              <span>To {summary?.sample.find((x) => x.contactId === previewFor)?.email ?? '…'}</span>
              <strong>{preview?.subject || <span className="muted">Choose a template to see the email</span>}</strong>
            </div>
            <div className="em-mail-body">
              {preview && <div dangerouslySetInnerHTML={{ __html: preview.html }} />}
              {preview && <p className="em-footer-note">If you would rather not get these emails, <u>unsubscribe here</u>.</p>}
            </div>
          </div>
          <Button variant="primary" icon="mail" loading={busy} disabled={!!fileError || !summary || !acct || !tpl || willSend === 0} onClick={send}>
            {willSend > 0 ? `Send ${plural(willSend, 'email')}` : 'Nobody to send to'}
          </Button>
        </aside>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- while and after sending

const TONE: Record<string, Tone> = { sent: 'success', failed: 'danger', skipped: 'neutral', queued: 'info', sending: 'info', cancelled: 'neutral' };

function Progress({ initial }: { initial: Batch }) {
  const { confirm, toast } = useFeedback();
  const [b, setB] = useState(initial);
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [tab, setTab] = useState<string>('');
  const [rows, setRows] = useState<Recipient[] | null>(null);
  const [checking, setChecking] = useState(false);
  const stalled = useRef(0);

  const loadRows = useCallback(() => api<Recipient[]>('GET', `/email/batches/${b.id}/recipients?${tab ? `status=${tab}&` : ''}limit=200`).then(setRows).catch(() => setRows([])), [b.id, tab]);
  useEffect(() => { loadRows(); }, [loadRows]);
  useEffect(() => { api<EmailAccount[]>('GET', '/email/accounts').then(setAccounts).catch(() => {}); }, [b.counts.sent]);
  // While the page is open and emails are waiting, keep asking the server to send the next few.
  useEffect(() => {
    if (b.status !== 'sending') return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      if (document.visibilityState === 'visible') {
        try {
          const next = await api<Batch>('POST', `/email/batches/${b.id}/continue`);
          stalled.current = next.counts.sent === b.counts.sent && next.counts.failed === b.counts.failed ? stalled.current + 1 : 0;
          setB(next);
          if (next.status !== 'sending') { loadRows(); return; }
        } catch { /* try again on the next tick */ }
      }
      if (!stop) setTimeout(tick, stalled.current > 2 ? 30_000 : 3000);
    };
    const h = setTimeout(tick, 1000);
    return () => { stop = true; clearTimeout(h); };
  }, [b.id, b.status, b.counts.sent, b.counts.failed, loadRows]);

  const c = b.counts;
  const toSend = c.sent + c.failed + c.queued + c.sending;
  const done = c.sent + c.failed;
  const pct = toSend ? Math.round((done / toSend) * 100) : 100;
  const acct = accounts.find((a) => a.id === b.account?.id);
  const limitReached = b.status === 'sending' && acct && acct.sentLast24h >= acct.dailyLimit && c.queued > 0;

  return (
    <>
      <PageHeader back={{ href: '/email/sent', label: 'Sent emails' }} title={b.templateName ?? 'Email send'}
        description={`Subject “${b.subject ?? ''}” · from ${b.account?.email ?? 'a removed address'} · started by ${b.createdByName ?? 'someone'} ${when(b.startedAt ?? b.createdAt, true)}`}
        actions={<>
          <Button icon="mail" loading={checking} onClick={async () => {
            setChecking(true);
            try { const r = await api<{ logged: number; errors: string[] }>('POST', '/email/replies/check'); toast(r.errors.length ? r.errors[0] : r.logged ? `${plural(r.logged, 'new reply', 'new replies')} logged.` : 'No new replies.', r.errors.length ? 'danger' : 'success'); setB(await api<Batch>('GET', `/email/batches/${b.id}`)); loadRows(); }
            catch (e) { toast((e as Error).message, 'danger'); } finally { setChecking(false); }
          }}>Check for replies</Button>
          {b.canCancel && b.status === 'sending' && <Button variant="danger" onClick={async () => {
            if (!(await confirm({ title: 'Stop sending?', body: `${plural(c.queued, 'email')} not sent yet will not go out. Emails already sent stay sent.`, confirm: 'Stop sending', danger: true }))) return;
            try { await api('POST', `/email/batches/${b.id}/cancel`); setB(await api<Batch>('GET', `/email/batches/${b.id}`)); toast('Sending stopped.'); loadRows(); } catch (e) { toast((e as Error).message, 'danger'); }
          }}>Stop sending</Button>}
        </>} />

      <Card>
        <div className="stack">
          <div className="em-progress-head">
            <strong>{b.status === 'sending' ? (limitReached ? 'Waiting for tomorrow’s allowance' : 'Sending…') : c.queued === 0 && c.cancelled > 0 ? 'Stopped' : 'Finished'}</strong>
            <span className="muted">{n(done)} of {n(toSend)}</span>
          </div>
          <div className="em-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Sent so far"><span style={{ width: `${pct}%` }} /></div>
          <div className="em-stats">
            <Stat label="Sent" value={c.sent} tone="success" />
            <Stat label="Replied" value={c.replied} tone="brand" />
            <Stat label="Waiting" value={c.queued + c.sending} />
            <Stat label="Not sent" value={c.failed} tone={c.failed ? 'danger' : undefined} />
            <Stat label="Left out" value={c.skipped} />
            {c.cancelled > 0 && <Stat label="Stopped" value={c.cancelled} />}
          </div>
          {limitReached && <Alert tone="info">{acct!.email} has sent its {n(acct!.dailyLimit)} emails for today. The rest go out automatically over the coming days; you can close this page.</Alert>}
          {b.status === 'sending' && !limitReached && <p className="hint">Emails go out while this page is open. If you close it, the rest still go out, a little more slowly.</p>}
        </div>
      </Card>

      <Card flush label="Recipients">
        <div className="segmented em-tabs" role="group" aria-label="Show">
          {[['', 'All'], ['sent', 'Sent'], ['replied', 'Replied'], ['queued', 'Waiting'], ['failed', 'Not sent'], ['skipped', 'Left out']].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => { setRows(null); setTab(k); }}>{label}</button>
          ))}
        </div>
        {!rows ? <div className="pad stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={28} />)}</div> : rows.length === 0 ? <p className="pad muted">Nobody here.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Contact</th><th>Email</th><th>Status</th><th>When</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.contactId}>
                    <td><Link className="row-title" href={`/records/contacts/${r.contactId}`}>{r.name || 'No name'}</Link></td>
                    <td>{r.email ?? <span className="muted">none</span>}</td>
                    <td>
                      <Badge tone={r.repliedAt ? 'brand' : TONE[r.status] ?? 'neutral'}>{r.repliedAt ? 'Replied' : STATUS_LABEL[r.status] ?? r.status}</Badge>
                      {r.reason && <span className="muted em-reason">{SKIP_LABEL[r.reason]}</span>}
                      {r.error && <span className="error em-reason">{r.error}</span>}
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
