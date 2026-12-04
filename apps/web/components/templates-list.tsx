'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useMe } from '@/components/lookups';
import { Alert, Button, ButtonLink, Card, EmptyState, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { api } from '@/lib/client';
import { canWriteTemplates, type EmailTemplate } from '@/lib/email';
import '@/components/email.css';

/** The templates of one channel (email or WhatsApp). */
export function TemplatesList({ channel }: { channel: 'email' | 'whatsapp' }) {
  const wa = channel === 'whatsapp';
  const home = wa ? '/whatsapp/templates' : '/email/templates';
  const me = useMe();
  const [list, setList] = useState<EmailTemplate[] | null>(null);
  const [error, setError] = useState('');
  const { toast, confirm } = useFeedback();
  const load = useCallback(() => { setError(''); api<EmailTemplate[]>('GET', `/email-templates${wa ? '?channel=whatsapp' : ''}`).then(setList).catch((e) => setError((e as Error).message)); }, [wa]);
  useEffect(() => { load(); }, [load]);
  const writer = canWriteTemplates(me?.role);

  return (
    <>
      <PageHeader title={wa ? 'WhatsApp templates' : 'Email templates'}
        description={wa
          ? 'Ready-made WhatsApp messages your team can send to contacts. Fields such as the contact’s first name and school are filled in for each person.'
          : 'Ready-made emails your team can send to contacts. Fields such as the contact\'s first name and school are filled in for each person when the email goes out.'}
        actions={writer && <ButtonLink variant="primary" icon="plus" href={`${home}/new`}>New template</ButtonLink>} />
      {error && <Alert onRetry={load}>Could not load templates: {error}</Alert>}
      <Card flush label={wa ? 'WhatsApp templates' : 'Email templates'}>
        {!list && !error && <div className="pad stack-sm">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} height={40} />)}</div>}
        {list && list.length === 0 && (
          <EmptyState icon={wa ? 'chat' : 'mail'} title={wa ? 'No WhatsApp templates yet' : 'No email templates yet'} action={writer && <ButtonLink size="sm" icon="plus" href={`${home}/new`}>New template</ButtonLink>}>
            For example: an introduction to Suraasa's teacher training, or a follow-up after a demo.
          </EmptyState>
        )}
        {list && list.length > 0 && (
          <ul className="em-list">
            {list.map((t) => (
              <li key={t.id} className="em-row">
                <Link className="em-row-main" href={`${home}/${t.id}`}>
                  <span className="em-row-title">{t.name}</span>
                  <span className="em-row-meta">{wa ? (t.body.length > 120 ? `${t.body.slice(0, 120)}…` : t.body) : t.subject}</span>
                  <span className="em-row-meta">{t.updatedByName ? `Last changed by ${t.updatedByName}` : `Made by ${t.createdByName ?? 'someone'}`} · {new Date(t.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                </Link>
                <div className="em-row-actions">
                  <ButtonLink size="sm" icon={t.can.edit ? 'edit' : 'eye'} href={`${home}/${t.id}`}>{t.can.edit ? 'Edit' : 'View'}</ButtonLink>
                  {t.can.delete && (
                    <Button size="sm" variant="ghost" icon="trash" onClick={async () => {
                      if (!(await confirm({ title: `Delete the template “${t.name}”?`, body: `It disappears from the list for everyone. ${wa ? 'Messages' : 'Emails'} already sent with it stay on each contact’s timeline.`, confirm: 'Delete template', danger: true }))) return;
                      try { await api('DELETE', `/email-templates/${t.id}`); toast(`“${t.name}” deleted.`); load(); } catch (e) { toast((e as Error).message, 'danger'); }
                    }}>Delete</Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
