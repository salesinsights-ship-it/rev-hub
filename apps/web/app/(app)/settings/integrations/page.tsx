'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isAdminRole, useMe } from '@/components/lookups';
import { Alert, Badge, ButtonLink, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/client';
import { KIND_LABEL, STATUS_TONE, fmtWhen, type Integration } from '@/lib/integrations';
import { ExecutionHistory } from './parts';

type Setup = { encryption: boolean; scheduler: boolean; kinds: string[] };
const STATUS_LABEL = { draft: 'Draft', active: 'Active', paused: 'Paused' } as const;

/** Settings > Custom integrations: every integration with its health, and the history of all sends. */
export default function IntegrationsPage() {
  const me = useMe();
  const [list, setList] = useState<Integration[] | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [l, s] = await Promise.all([api<Integration[]>('GET', '/integrations'), api<Setup>('GET', '/integrations/setup')]);
      setList(l); setSetup(s);
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const names = useMemo(() => Object.fromEntries((list ?? []).map((i) => [i.id, i.name])), [list]);
  if (me && !isAdminRole(me.role)) return <Card><EmptyState icon="link" title="Only CRM admins can manage integrations" /></Card>;
  const shown = (list ?? []).filter((i) => (!status || i.status === status) && (!q.trim() || i.name.toLowerCase().includes(q.trim().toLowerCase())));
  const failing = (list ?? []).filter((i) => i.status === 'active' && i.failureCount > 0);

  return (
    <>
      <PageHeader title="Custom integrations"
        description="Connect the CRM to your other systems. Each integration can be tested with a real request before it goes live, and every send and every request received is kept in the history for 30 days."
        actions={<><ButtonLink icon="plus" href="/settings/integrations/new/api">Connect an API</ButtonLink><ButtonLink icon="plus" href="/settings/integrations/new/receive">Receive a webhook</ButtonLink><ButtonLink variant="primary" icon="plus" href="/settings/integrations/new">Send a webhook</ButtonLink></>} />
      {setup && !setup.encryption && <Alert tone="warning">The server has no encryption key yet, so tokens, passwords and signing secrets cannot be saved. An admin adds INTEGRATIONS_ENCRYPTION_KEY to the API project in Vercel (see docs/integrations.md).</Alert>}
      {setup && !setup.scheduler && <Alert tone="info">Sends happen straight after each change. Automatic retries of failed sends also need CRON_SECRET in Vercel; until then, use Retry now in the history.</Alert>}
      {error && <Alert onRetry={load}>{error}</Alert>}

      <Card flush label="Integrations">
        <div className="pad toolbar">
          <input className="input grow" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" aria-label="Search integrations by name" />
          <div className="segmented" role="group" aria-label="Status">
            {[['', 'All'], ['active', 'Active'], ['paused', 'Paused'], ['draft', 'Drafts']].map(([v, l]) => <button key={v} type="button" aria-pressed={status === v} onClick={() => setStatus(v)}>{l}</button>)}
          </div>
        </div>
        {!list && !error && <div className="pad stack-sm">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} height={40} />)}</div>}
        {list && list.length === 0 && (
          <EmptyState icon="link" title="No integrations yet" action={<span className="row"><ButtonLink size="sm" icon="plus" href="/settings/integrations/new">Send a webhook</ButtonLink><ButtonLink size="sm" icon="plus" href="/settings/integrations/new/receive">Receive a webhook</ButtonLink><ButtonLink size="sm" icon="plus" href="/settings/integrations/new/api">Connect an API</ButtonLink></span>}>
            For example: tell your website the moment a lead is created, or let your website's enquiry form add contacts here.
          </EmptyState>
        )}
        {list && list.length > 0 && shown.length === 0 && <p className="pad muted">No integrations match.</p>}
        {shown.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Type</th><th>Status</th><th>Sends when</th><th>Last run</th><th>Successful</th><th>Failed</th></tr></thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i.id}>
                    <td><Link href={`/settings/integrations/${i.id}`} className="ci-name">{i.name}</Link>{i.description && <div className="muted small">{i.description}</div>}</td>
                    <td>{KIND_LABEL[i.kind]}</td>
                    <td><Badge tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Badge></td>
                    <td className="small">{i.kind === 'api' ? `${((i.config as unknown as { requests?: unknown[] }).requests ?? []).length} saved requests` : i.config.events?.length ? i.config.events.join(', ') : <span className="muted">Not chosen</span>}</td>
                    <td>{fmtWhen(i.lastExecutedAt)}</td>
                    <td>{i.successCount}</td>
                    <td>{i.failureCount > 0 ? <span className="ci-error">{i.failureCount}</span> : 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {failing.length > 0 && <Alert tone="warning">{failing.length === 1 ? `“${failing[0].name}” has` : `${failing.length} active integrations have`} failed sends. Filter the history by Failed or Abandoned to see the other system's answer and retry.</Alert>}

      {list && list.length > 0 && (
        <Card title="History" label="History of all sends">
          <ExecutionHistory names={names} />
        </Card>
      )}
    </>
  );
}
