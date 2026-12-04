'use client';
import { useCallback, useEffect, useState } from 'react';
import { isAdminRole, useMe } from '@/components/lookups';
import { Alert, Badge, Button, Card, Dialog, EmptyState, PageHeader, Skeleton, useFeedback, type Tone } from '@/components/ui';
import { api, ApiError } from '@/lib/client';
import { when } from '@/lib/objects';
import { n, type EmailAccount } from '@/lib/email';
import '@/components/email.css';

const STATUS: Record<EmailAccount['status'], [string, Tone]> = { active: ['Ready', 'success'], needs_setup: ['Not checked yet', 'warning'], error: ['Problem', 'danger'], paused: ['Paused', 'neutral'] };
interface Suppression { email: string; reason: string; source: string | null; createdAt: string }

/** Settings > Email sending: the Gmail addresses Rev Hub sends from, and the do-not-email list. Admins only. */
export default function EmailSettings() {
  const me = useMe();
  const { toast, confirm } = useFeedback();
  const [list, setList] = useState<EmailAccount[] | null>(null);
  const [keyOk, setKeyOk] = useState(true);
  const [sup, setSup] = useState<Suppression[]>([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<EmailAccount | 'new' | null>(null);
  const [busy, setBusy] = useState('');
  const load = useCallback(() => {
    setError('');
    api<EmailAccount[]>('GET', '/email/accounts').then(setList).catch((e) => setError((e as Error).message));
    api<{ encryptionKey: boolean }>('GET', '/email/setup').then((s) => setKeyOk(s.encryptionKey)).catch(() => {});
    api<Suppression[]>('GET', '/email/suppressions').then(setSup).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  const act = async (id: string, fn: () => Promise<{ ok?: boolean; error?: string | null } | void>, done: string) => {
    setBusy(id);
    try { const r = await fn(); if (r && r.ok === false) toast(r.error ?? 'It did not work', 'danger'); else toast(done); load(); }
    catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(''); }
  };

  if (me && !isAdminRole(me.role)) return <Card><EmptyState icon="mail" title="Only CRM admins can change email sending" /></Card>;
  return (
    <>
      <PageHeader title="Email sending"
        description="The Gmail addresses your team can send bulk emails from. Rev Hub signs in to each one with a Google app password, sends through it, and picks up replies from its inbox."
        actions={<Button variant="primary" icon="plus" disabled={!keyOk} onClick={() => setEditing('new')}>Add an address</Button>} />
      {!keyOk && <Alert tone="warning">The server encryption key (INTEGRATIONS_ENCRYPTION_KEY) is not set, so app passwords cannot be stored safely. It is the same key Custom integrations use.</Alert>}
      {error && <Alert onRetry={load}>{error}</Alert>}
      <Card flush label="Sending addresses">
        {!list && !error && <div className="pad stack-sm"><Skeleton height={48} /><Skeleton height={48} /></div>}
        {list && list.length === 0 && <EmptyState icon="mail" title="No sending addresses yet" action={keyOk && <Button size="sm" icon="plus" onClick={() => setEditing('new')}>Add an address</Button>}>Add the Gmail addresses your team should send from.</EmptyState>}
        {list && list.length > 0 && (
          <ul className="em-list">
            {list.map((a) => (
              <li key={a.id} className="em-row">
                <div className="em-row-main">
                  <span className="em-row-title">{a.displayName} <Badge tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</Badge></span>
                  <span className="em-row-meta">{a.email} · {n(a.sentLast24h)} of {n(a.dailyLimit)} sent in the last 24 hours{a.queued ? ` · ${n(a.queued)} waiting` : ''} · replies last checked {a.repliesCheckedAt ? when(a.repliesCheckedAt, true) : 'never'}</span>
                  {a.lastError && <span className="error em-reason">{a.lastError}</span>}
                </div>
                <div className="em-row-actions">
                  {a.status !== 'paused' && <Button size="sm" loading={busy === a.id} onClick={() => act(a.id, () => api('POST', `/email/accounts/${a.id}/check`), `${a.email} works.`)}>Check</Button>}
                  <Button size="sm" icon="edit" onClick={() => setEditing(a)}>Edit</Button>
                  {a.status === 'paused'
                    ? <Button size="sm" onClick={() => act(a.id, () => api('POST', `/email/accounts/${a.id}/resume`), 'Sending resumed.')}>Resume</Button>
                    : <Button size="sm" variant="ghost" onClick={() => act(a.id, () => api('POST', `/email/accounts/${a.id}/pause`), 'Paused. Nothing is sent from it until you resume.')}>Pause</Button>}
                  <Button size="sm" variant="ghost" icon="trash" onClick={async () => {
                    if (await confirm({ title: `Remove ${a.email}?`, body: 'Emails still waiting to go from this address will not be sent. Emails already sent stay on the timeline. The app password is deleted.', confirm: 'Remove', danger: true }))
                      act(a.id, () => api('DELETE', `/email/accounts/${a.id}`), `${a.email} removed.`);
                  }}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Sending safely">
        <ul className="em-tips">
          <li><strong>Start small.</strong> A mailbox that suddenly sends hundreds of emails can be blocked by Google. Start each address at 50 to 100 a day for the first week, then raise the daily limit a little each week. Gmail never allows more than 2,000 a day.</li>
          <li><strong>Every bulk email has an unsubscribe link.</strong> Anyone who uses it, replies “unsubscribe”, or whose address bounces goes on the do-not-email list below and is skipped from then on.</li>
          <li><strong>Replies</strong> are picked up from the inbox when someone opens a contact or the Sent emails page, and once a day. Only replies from people Rev Hub emailed are copied in; the rest of the inbox is never read into the CRM.</li>
        </ul>
      </Card>

      <Card flush title={`Do-not-email list (${n(sup.length)})`} label="Do-not-email list">
        {sup.length === 0 ? <p className="pad muted">Nobody yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Address</th><th>Why</th><th>Since</th><th /></tr></thead>
              <tbody>
                {sup.slice(0, 200).map((s) => (
                  <tr key={s.email}>
                    <td>{s.email}</td>
                    <td>{s.reason === 'bounced' ? 'Bounced' : s.reason === 'unsubscribed' ? 'Unsubscribed' : 'Added by hand'}{s.source ? <span className="muted"> · {s.source}</span> : null}</td>
                    <td className="muted">{when(s.createdAt, true)}</td>
                    <td><button type="button" className="link-btn" onClick={async () => {
                      if (await confirm({ title: `Allow emails to ${s.email} again?`, body: 'Only do this if the person asked to be emailed again, or the address now works.', confirm: 'Allow again' }))
                        act(s.email, () => api('DELETE', `/email/suppressions/${encodeURIComponent(s.email)}`), `${s.email} can be emailed again.`);
                    }}>Allow again</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editing && <AccountDialog account={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={(m, ok) => { setEditing(null); toast(m, ok ? 'success' : 'danger'); load(); }} />}
    </>
  );
}

function AccountDialog({ account, onClose, onSaved }: { account: EmailAccount | null; onClose: () => void; onSaved: (message: string, ok: boolean) => void }) {
  const [email, setEmail] = useState(account?.email ?? '');
  const [name, setName] = useState(account?.displayName ?? '');
  const [limit, setLimit] = useState(String(account?.dailyLimit ?? 100));
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog wide title={account ? `Edit ${account.email}` : 'Add a sending address'} onClose={onClose}
      description={account ? 'Leave the app password empty to keep the one saved.' : 'Rev Hub checks the address and app password as soon as you save.'}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault(); setError(''); setBusy(true);
        try {
          const body = { displayName: name, dailyLimit: Number(limit), ...(password ? { password } : {}) };
          const r = account
            ? await api<{ ok: boolean; error: string | null }>('PATCH', `/email/accounts/${account.id}`, body)
            : await api<{ ok: boolean; error: string | null }>('POST', '/email/accounts', { ...body, email });
          if (!r.ok && password) { setError(r.error ?? 'Google did not accept it'); setBusy(false); return; }
          onSaved(r.ok ? `${email} is ready to send.` : 'Saved.', true);
        } catch (x) { setError(x instanceof ApiError ? x.message : 'Something went wrong'); setBusy(false); }
      }}>
        {!account && <label className="field"><span>Gmail address<span className="req">*</span></span><input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="sales@suraasa.com" autoFocus /></label>}
        <label className="field"><span>Name people see<span className="req">*</span></span><input className="input" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Shrayansh from Suraasa" />
          <span className="hint">Shown as the sender in the inbox, and used for the “Your name (the sender)” field in templates.</span></label>
        <label className="field"><span>Most emails a day<span className="req">*</span></span><input className="input" type="number" min={1} max={2000} required value={limit} onChange={(e) => setLimit(e.target.value)} />
          <span className="hint">Start with 50 to 100 and raise it slowly. Gmail’s own limit is 2,000.</span></label>
        <label className="field"><span>Google app password{!account && <span className="req">*</span>}</span>
          <input className="input" type="password" autoComplete="new-password" required={!account} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="16 letters, like abcd efgh ijkl mnop" /></label>
        <details className="em-steps">
          <summary>How to get an app password</summary>
          <ol>
            <li>Sign in to Google as <strong>{email || 'this address'}</strong>.</li>
            <li>Turn on 2-Step Verification at <a href="https://myaccount.google.com/signinoptions/twosv" target="_blank" rel="noreferrer">myaccount.google.com/signinoptions/twosv</a>, if it is not on already.</li>
            <li>Open <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">myaccount.google.com/apppasswords</a>, type <strong>Rev Hub</strong> as the name, and press Create.</li>
            <li>Copy the 16-letter password Google shows and paste it above. Google shows it only once.</li>
          </ol>
          <p className="hint">If Google says app passwords are not available, your Google Workspace admin has switched them off for your account and needs to allow them.</p>
        </details>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions"><Button variant="primary" loading={busy}>{account ? 'Save' : 'Add and check'}</Button><Button type="button" onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}
