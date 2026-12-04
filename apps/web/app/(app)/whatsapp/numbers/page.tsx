'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { isAdminRole, useMe } from '@/components/lookups';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Skeleton, useFeedback, type Tone } from '@/components/ui';
import { api, ApiError } from '@/lib/client';
import { n } from '@/lib/email';
import { when } from '@/lib/objects';
import { prettyPhone, type WaSender } from '@/lib/whatsapp';
import { PhoneRisk } from '../send/[id]/send';
import '@/components/email.css';
import '@/components/whatsapp.css';

const STATUS: Record<WaSender['status'], [string, Tone]> = { active: ['Ready', 'success'], needs_setup: ['Not checked yet', 'warning'], error: ['Problem', 'danger'], paused: ['Paused', 'neutral'] };
interface Suppression { phone: string; reason: string; source: string | null; createdAt: string }
const REASON: Record<string, string> = { opted_out: 'Said no', not_on_whatsapp: 'Not on WhatsApp', manual: 'Added by hand' };

/** The WhatsApp numbers Rev Hub can send from, and the numbers never to message. */
export default function WhatsAppNumbersPage() {
  const me = useMe();
  const { toast, confirm } = useFeedback();
  const [list, setList] = useState<WaSender[] | null>(null);
  const [max, setMax] = useState(50);
  const [sup, setSup] = useState<Suppression[]>([]);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [limitFor, setLimitFor] = useState('');
  const admin = isAdminRole(me?.role);
  const load = useCallback(() => {
    setError('');
    api<WaSender[]>('GET', '/whatsapp/senders').then(setList).catch((e) => setError((e as Error).message));
    api<{ phoneDailyMax: number }>('GET', '/whatsapp/setup').then((s) => setMax(s.phoneDailyMax)).catch(() => {});
    api<Suppression[]>('GET', '/whatsapp/suppressions').then(setSup).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setFormError(''); setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      await api('POST', '/whatsapp/senders', { kind: 'phone', label: f.get('label'), phone: f.get('phone'), dailyLimit: f.get('dailyLimit') });
      toast('Phone added.'); setAdding(false); load();
    } catch (x) { setFormError(x instanceof ApiError ? x.message : 'Something went wrong'); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="WhatsApp numbers"
        description="The WhatsApp numbers your team sends from. Add your own phone to send messages one at a time by hand. WhatsApp Business numbers, which send by themselves, come next."
        actions={!adding && <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Add my phone</Button>} />
      {error && <Alert onRetry={load}>{error}</Alert>}

      {adding && (
        <Card title="Add your phone">
          <form className="stack" onSubmit={add}>
            <PhoneRisk />
            <div className="wa-sender-add">
              <label className="field"><span>Name<span className="req">*</span></span>
                <input className="input" name="label" required maxLength={120} autoFocus placeholder={`For example: ${me?.name?.split(' ')[0] ?? 'My'}’s phone`} />
              </label>
              <label className="field"><span>WhatsApp number<span className="req">*</span></span>
                <input className="input" name="phone" required inputMode="tel" placeholder="+91 98765 43210" />
              </label>
              <label className="field"><span>Chats a day</span>
                <input className="input" name="dailyLimit" type="number" min={1} max={max} defaultValue={30} />
              </label>
              <div className="form-actions"><Button variant="primary" loading={busy}>Add</Button><Button type="button" onClick={() => { setAdding(false); setFormError(''); }}>Cancel</Button></div>
            </div>
            <span className="hint">At most {max} a day. Start lower, around 20 to 30, and only raise it if people are replying and nobody is blocking you.</span>
            {formError && <Alert>{formError}</Alert>}
          </form>
        </Card>
      )}

      <Card flush label="WhatsApp numbers">
        {!list && !error && <div className="pad stack-sm"><Skeleton height={48} /><Skeleton height={48} /></div>}
        {list && list.length === 0 && <EmptyState icon="phone" title="No WhatsApp numbers yet" action={!adding && <Button size="sm" icon="plus" onClick={() => setAdding(true)}>Add my phone</Button>}>Add the phone you will send from.</EmptyState>}
        {list && list.length > 0 && (
          <ul className="em-list">
            {list.map((s) => (
              <li key={s.id} className="em-row">
                <div className="em-row-main">
                  <span className="em-row-title">{s.label} <Badge tone={STATUS[s.status][1]}>{STATUS[s.status][0]}</Badge></span>
                  <span className="em-row-meta">{prettyPhone(s.phone)} · {s.kind === 'phone' ? `own WhatsApp, sent by hand · added by ${s.createdByName ?? 'someone'}` : 'WhatsApp Business'} · {n(s.sentLast24h)} of {n(s.dailyLimit)} in the last 24 hours{s.queued ? ` · ${n(s.queued)} to go` : ''}</span>
                  {s.lastError && <span className="error em-reason">{s.lastError}</span>}
                </div>
                {s.can.edit && (
                  <div className="em-row-actions">
                    {limitFor === s.id ? (
                      <form className="toolbar" onSubmit={async (e) => {
                        e.preventDefault();
                        const v = new FormData(e.currentTarget).get('dailyLimit');
                        try { await api('PATCH', `/whatsapp/senders/${s.id}`, { dailyLimit: v }); toast('Daily limit changed.'); setLimitFor(''); load(); } catch (x) { toast((x as Error).message, 'danger'); }
                      }}>
                        <input className="input compact" name="dailyLimit" type="number" min={1} max={s.kind === 'phone' ? max : 100000} defaultValue={s.dailyLimit} aria-label="Chats a day" autoFocus style={{ width: 90 }} />
                        <Button size="sm" variant="primary">Save</Button>
                        <Button size="sm" type="button" onClick={() => setLimitFor('')}>Cancel</Button>
                      </form>
                    ) : <Button size="sm" icon="edit" onClick={() => setLimitFor(s.id)}>Daily limit</Button>}
                    <Button size="sm" variant="ghost" icon="trash" onClick={async () => {
                      if (!(await confirm({ title: `Remove ${s.label}?`, body: 'Messages still to go from this number are dropped. Messages already sent stay on the timeline.', confirm: 'Remove', danger: true }))) return;
                      try { await api('DELETE', `/whatsapp/senders/${s.id}`); toast(`${s.label} removed.`); load(); } catch (e) { toast((e as Error).message, 'danger'); }
                    }}>Remove</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Never message these numbers" flush>
        {sup.length === 0 ? <p className="pad muted">Nobody yet. When you mark someone as “They said no” or “Not on WhatsApp” during a send, their number appears here and is left out of every send.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Number</th><th>Why</th><th>Since</th>{admin && <th />}</tr></thead>
              <tbody>
                {sup.map((x) => (
                  <tr key={x.phone}>
                    <td>{prettyPhone(x.phone)}</td>
                    <td>{REASON[x.reason] ?? x.reason}</td>
                    <td className="muted">{when(x.createdAt, true)}</td>
                    {admin && <td><Button size="sm" variant="ghost" onClick={async () => {
                      if (!(await confirm({ title: `Allow messages to ${prettyPhone(x.phone)} again?`, body: 'Only do this if the person asked to hear from you again.', confirm: 'Allow again' }))) return;
                      try { await api('DELETE', `/whatsapp/suppressions/${encodeURIComponent(x.phone)}`); toast('Done.'); load(); } catch (e) { toast((e as Error).message, 'danger'); }
                    }}>Allow again</Button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
