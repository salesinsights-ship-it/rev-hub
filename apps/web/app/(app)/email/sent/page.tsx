'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, ButtonLink, Card, EmptyState, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { api } from '@/lib/client';
import { when } from '@/lib/objects';
import { n, plural, type Batch } from '@/lib/email';
import '@/components/email.css';

/** Every bulk send, newest first, with how many went out and how many people replied. */
export default function SentEmailsPage() {
  const { toast } = useFeedback();
  const [list, setList] = useState<Batch[] | null>(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const load = useCallback(() => { setError(''); api<Batch[]>('GET', '/email/batches').then(setList).catch((e) => setError((e as Error).message)); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      <PageHeader title="Sent emails"
        description="Bulk emails sent from Rev Hub. To send one, select contacts in the Contacts table and press Send email. Each email and each reply is also on the contact’s timeline."
        actions={<>
          <Button icon="mail" loading={checking} onClick={async () => {
            setChecking(true);
            try { const r = await api<{ logged: number; errors: string[] }>('POST', '/email/replies/check'); toast(r.errors.length ? r.errors[0] : r.logged ? `${plural(r.logged, 'new reply', 'new replies')} logged.` : 'No new replies.', r.errors.length ? 'danger' : 'success'); load(); }
            catch (e) { toast((e as Error).message, 'danger'); } finally { setChecking(false); }
          }}>Check for replies</Button>
          <ButtonLink href="/email/templates" icon="edit">Templates</ButtonLink>
          <ButtonLink variant="primary" href="/records/contacts" icon="contact">Choose contacts</ButtonLink>
        </>} />
      {error && <Alert onRetry={load}>{error}</Alert>}
      <Card flush label="Sent emails">
        {!list && !error && <div className="pad stack-sm">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} height={44} />)}</div>}
        {list && list.length === 0 && <EmptyState icon="mail" title="Nothing sent yet">Select contacts in the Contacts table and press Send email.</EmptyState>}
        {list && list.length > 0 && (
          <ul className="em-list">
            {list.map((b) => {
              const waiting = b.counts.queued + b.counts.sending;
              return (
                <li key={b.id} className="em-row">
                  <Link className="em-row-main" href={`/email/send/${b.id}`}>
                    <span className="em-row-title">{b.templateName ?? 'Email'} {b.status === 'sending' ? <Badge tone="info">Sending</Badge> : null}</span>
                    <span className="em-row-meta">{plural(b.counts.sent + b.counts.queued + b.counts.sending + b.counts.failed, 'email')} · from {b.account?.email ?? 'a removed address'} · {b.createdByName ?? 'someone'} · {when(b.startedAt ?? b.createdAt, true)}</span>
                  </Link>
                  <div className="em-row-nums">
                    <span><strong>{n(b.counts.sent)}</strong> sent</span>
                    <span><strong>{n(b.counts.replied)}</strong> replied</span>
                    {waiting > 0 && <span><strong>{n(waiting)}</strong> waiting</span>}
                    {b.counts.failed > 0 && <span className="error"><strong>{n(b.counts.failed)}</strong> not sent</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
