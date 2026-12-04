'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, ButtonLink, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/client';
import { n, plural } from '@/lib/email';
import { when } from '@/lib/objects';
import { prettyPhone, type WaBatch } from '@/lib/whatsapp';
import '@/components/email.css';

/** Every WhatsApp send, newest first, with how many went out and how many people replied. */
export default function WhatsAppSendsPage() {
  const [list, setList] = useState<WaBatch[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => { setError(''); api<WaBatch[]>('GET', '/whatsapp/batches').then(setList).catch((e) => setError((e as Error).message)); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      <PageHeader title="WhatsApp sends"
        description="WhatsApp messages sent to contacts from Rev Hub. To send one, select contacts in the Contacts table and press Send WhatsApp. Each message and each reply is also on the contact’s timeline."
        actions={<>
          <ButtonLink href="/whatsapp/templates" icon="edit">Templates</ButtonLink>
          <ButtonLink href="/whatsapp/numbers" icon="phone">Numbers</ButtonLink>
          <ButtonLink variant="primary" href="/records/contacts" icon="contact">Choose contacts</ButtonLink>
        </>} />
      {error && <Alert onRetry={load}>{error}</Alert>}
      <Card flush label="WhatsApp sends">
        {!list && !error && <div className="pad stack-sm">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} height={44} />)}</div>}
        {list && list.length === 0 && <EmptyState icon="chat" title="Nothing sent yet">Select contacts in the Contacts table and press Send WhatsApp.</EmptyState>}
        {list && list.length > 0 && (
          <ul className="em-list">
            {list.map((b) => {
              const toGo = b.counts.queued + b.counts.opened + b.counts.sending;
              return (
                <li key={b.id} className="em-row">
                  <Link className="em-row-main" href={`/whatsapp/send/${b.id}`}>
                    <span className="em-row-title">{b.templateName ?? 'WhatsApp'} {b.status === 'sending' ? <Badge tone="info">{b.sender?.kind === 'phone' && b.mine ? 'Carry on' : 'In progress'}</Badge> : null}</span>
                    <span className="em-row-meta">{plural(b.counts.sent + toGo + b.counts.failed, 'message')} · from {b.sender ? `${b.sender.label} (${prettyPhone(b.sender.phone)})` : 'a removed number'} · {b.createdByName ?? 'someone'} · {when(b.startedAt ?? b.createdAt, true)}</span>
                  </Link>
                  <div className="em-row-nums">
                    <span><strong>{n(b.counts.sent)}</strong> sent</span>
                    <span><strong>{n(b.counts.replied)}</strong> replied</span>
                    {toGo > 0 && <span><strong>{n(toGo)}</strong> to go</span>}
                    {b.counts.failed > 0 && <span className="error"><strong>{n(b.counts.failed)}</strong> not on WhatsApp</span>}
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
