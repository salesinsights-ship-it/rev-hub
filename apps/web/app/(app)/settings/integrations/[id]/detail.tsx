'use client';
import { ColoredSelect } from '@/components/colored-select';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Alert, Badge, Button, ButtonLink, Card, Dialog, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { api } from '@/lib/client';
import {
  IN_CONTENT_LABEL, KIND_LABEL, ON_MATCH_LABEL, STATUS_TONE, fmtWhen, type EventInfo, type InboundConfig, type Integration, type TargetField, type TestResult, type TryResult,
} from '@/lib/integrations';
import { ExecutionHistory, TestResultView } from '../parts';
import { AddressBox, TryResultView } from '../receive-wizard';
import type { ApiConfig } from '@/lib/integrations';

const STATUS_LABEL = { draft: 'Draft', active: 'Active', paused: 'Paused' } as const;
const AUTH_LABEL: Record<string, string> = { none: 'None', bearer: 'Bearer token', api_key: 'API key', basic: 'Basic authentication', oauth2: 'OAuth 2.0', custom: 'Custom authentication headers' };

/** One integration: what it does, its actions (test, activate or pause, duplicate, rotate secret, delete) and its history. */
export function IntegrationDetail({ id }: { id: string }) {
  const router = useRouter();
  const { toast, confirm } = useFeedback();
  const [x, setX] = useState<Integration | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [labels, setLabels] = useState<Record<string, string>>({});
  useEffect(() => { api<EventInfo[]>('GET', '/integrations/events').then((l) => setLabels(Object.fromEntries(l.map((e) => [e.type, e.label])))).catch(() => {}); }, []);

  const load = useCallback(async () => {
    setError('');
    try { setX(await api<Integration>('GET', `/integrations/${id}`)); } catch (e) { setError((e as Error).message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); toast(done); await load(); setRefresh((n) => n + 1); } catch (e) { toast((e as Error).message, 'danger'); } finally { setBusy(false); }
  };

  if (!x) return <Card>{error ? <Alert onRetry={load}>{error}</Alert> : <div className="stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={32} />)}</div>}</Card>;
  const c = x.config;
  const incoming = x.kind === 'webhook_in';
  const apiConn = x.kind === 'api';
  const setStatus = (status: Integration['status'], done: string) => run(() => api('POST', `/integrations/${id}/status`, { status }), done);

  return (
    <>
      <PageHeaderWithBack x={x} actions={
        <>
          <ButtonLink icon="edit" href={`/settings/integrations/${id}/edit`}>Edit</ButtonLink>
          {apiConn
            ? <ButtonLink href={`/settings/integrations/${id}/edit?step=requests`}>Test requests</ButtonLink>
            : <Button disabled={busy} onClick={() => setTesting(true)}>{incoming ? 'Try the mapping' : 'Send a test'}</Button>}
          {x.status === 'active'
            ? <Button disabled={busy} onClick={() => setStatus('paused', incoming ? 'Paused. Requests are refused (503) until you activate it again.' : apiConn ? 'Paused. Its requests cannot be used until you activate it again.' : 'Paused. Nothing more is sent until you activate it again.')}>Pause</Button>
            : <Button variant="primary" disabled={busy} onClick={() => setStatus('active', incoming ? 'Active. Each request now creates or updates a contact.' : apiConn ? 'Active. Its saved requests can now be used.' : 'Active. It sends from the next matching change.')}>Activate</Button>}
        </>
      } />
      {error && <Alert onRetry={load}>{error}</Alert>}
      {secret && (
        <Alert tone="info">
          <span className="stack-sm"><span>New secret, shown only now. The old one has stopped working, so update the other system.</span><code className="ci-code">{secret}</code></span>
        </Alert>
      )}

      {apiConn ? <ApiSummary x={x} /> : incoming ? <InboundSummary x={x} /> : (
      <Card title="What it does" label="Settings summary">
        <ul className="ci-summary">
          <li><span>Type</span><strong>{KIND_LABEL[x.kind]}</strong></li>
          <li><span>Sends to</span><strong className="ci-break">{c.method} {c.url || 'Not set'}</strong></li>
          <li><span>Sends when</span><strong>{c.events?.length ? c.events.map((e) => labels[e] ?? e).join(', ') : 'No events chosen'}</strong></li>
          <li><span>Only when</span><strong>{c.conditions?.rules.length ? `${c.conditions.rules.length} condition${c.conditions.rules.length > 1 ? 's' : ''} (${c.conditions.match === 'all' ? 'all must match' : 'any can match'})` : 'Always'}</strong></li>
          <li><span>Sign-in</span><strong>{AUTH_LABEL[c.auth?.type ?? 'none'] ?? c.auth?.type}{x.hasSecrets ? ' · secrets stored encrypted' : ''}</strong></li>
          <li><span>Signature</span><strong>{c.sign && x.secretHints.signingSecret ? `X-CRM-Signature (${x.secretHints.signingSecret})` : 'Not signed'}</strong></li>
          <li><span>Retries</span><strong>Up to {c.retry?.maxAttempts} attempts, waiting longer each time</strong></li>
          <li><span>Last run</span><strong>{fmtWhen(x.lastExecutedAt)} · {x.successCount} successful, {x.failureCount} failed</strong></li>
        </ul>
      </Card>)}

      <Card title="History" label="History of this integration">
        <ExecutionHistory integrationId={id} refreshKey={refresh} onChanged={load} />
      </Card>

      <Card title="More actions">
        <div className="form-actions">
          <Button disabled={busy} onClick={() => run(async () => { const r = await api<{ id: string }>('POST', `/integrations/${id}/duplicate`); router.push(`/settings/integrations/${r.id}/edit`); }, apiConn ? 'Copied as a draft, with the same credentials.' : 'Copied as a draft. Its signing secret is new: use New signing secret on the copy to see it.')}>Duplicate</Button>
          {!apiConn && <Button disabled={busy} onClick={async () => {
            if (await confirm({ title: 'Make a new signing secret?', body: incoming ? 'The current secret stops working at once: requests signed (or sent) with it are refused until the other system has the new one.' : 'The current secret stops working at once. The other system must be given the new one to keep checking signatures.', confirm: 'Make new secret' })) {
              run(async () => { const r = await api<{ signingSecret: string }>('POST', `/integrations/${id}/signing-secret`); setSecret(r.signingSecret); }, 'New signing secret made.');
            }
          }}>New signing secret</Button>}
          {incoming && <Button disabled={busy} onClick={async () => {
            if (await confirm({ title: 'Make a new address?', body: 'The current address stops working at once (requests to it are refused). The secret, settings and history stay the same. Give the new address to the other system.', confirm: 'Make new address' })) {
              run(() => api('POST', `/integrations/${id}/address`), 'New address made. Copy it from the summary above.');
            }
          }}>New address</Button>}
          {x.status !== 'draft' && <Button disabled={busy} onClick={() => setStatus('draft', 'Moved back to draft.')}>Back to draft</Button>}
          <Button variant="danger" disabled={busy} onClick={async () => {
            if (await confirm({ title: `Delete “${x.name}”?`, body: incoming ? 'Its address stops working at once, requests waiting to be processed are dropped and its secret is removed. Contacts it already made stay. This cannot be undone.' : 'Nothing more is sent, waiting retries are cancelled and its stored secrets are removed. This cannot be undone.', confirm: 'Delete', danger: true })) {
              setBusy(true);
              try { await api('DELETE', `/integrations/${id}`); toast('Integration deleted.'); router.replace('/settings/integrations'); } catch (e) { toast((e as Error).message, 'danger'); setBusy(false); }
            }
          }}>Delete</Button>
        </div>
      </Card>

      {testing && (incoming ? <TryDialog x={x} onClose={() => setTesting(false)} /> : <TestDialog x={x} onClose={() => setTesting(false)} onDone={() => { load(); setRefresh((n) => n + 1); }} />)}
    </>
  );
}

function ApiSummary({ x }: { x: Integration }) {
  const c = x.config as unknown as ApiConfig;
  return (
    <Card title="What it does" label="Settings summary">
      <ul className="ci-summary">
        <li><span>Type</span><strong>{KIND_LABEL[x.kind]}</strong></li>
        <li><span>Base address</span><strong className="ci-break">{c.baseUrl || 'Not set'}{c.version?.in === 'path' ? `/${c.version.value}` : ''}</strong></li>
        {c.version?.in && c.version.in !== 'none' && c.version.in !== 'path' && <li><span>Version</span><strong>{c.version.value} ({c.version.in === 'header' ? `header ${c.version.name}` : `parameter ${c.version.name}`})</strong></li>}
        <li><span>Sign-in</span><strong>{AUTH_LABEL[c.auth?.type ?? 'none'] ?? c.auth?.type}{x.hasSecrets ? ' · secrets stored encrypted' : ''}</strong></li>
        <li><span>Time limit</span><strong>{c.timeoutSeconds} seconds, {c.retry?.attempts ?? 0} {(c.retry?.attempts ?? 0) === 1 ? 'retry' : 'retries'}</strong></li>
        <li><span>Last run</span><strong>{fmtWhen(x.lastExecutedAt)} · {x.successCount} successful, {x.failureCount} failed</strong></li>
      </ul>
      <table className="table ci-fields">
        <thead><tr><th>Request</th><th>Saved as</th><th>Last test</th></tr></thead>
        <tbody>
          {(c.requests ?? []).length === 0 && <tr><td colSpan={3} className="muted">No requests saved yet.</td></tr>}
          {(c.requests ?? []).map((r) => (
            <tr key={r.id}>
              <td><span className="ci-method">{r.method}</span> {r.name} <code className="ci-code">{r.path}</code></td>
              <td>{r.use === 'search' ? 'Search function' : 'API action'}</td>
              <td>{r.lastTest ? <Badge tone={r.lastTest.ok ? 'success' : 'danger'}>{r.lastTest.ok ? `Passed (${r.lastTest.status})` : `Failed${r.lastTest.status ? ` (${r.lastTest.status})` : ''}`}</Badge> : <Badge>Not tested</Badge>} {r.lastTest && <span className="muted small">{fmtWhen(r.lastTest.at)}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function PageHeaderWithBack({ x, actions }: { x: Integration; actions: ReactNode }) {
  return (
    <PageHeader back={{ href: '/settings/integrations', label: 'Custom integrations' }}
      title={<span className="row">{x.name} <Badge tone={STATUS_TONE[x.status]}>{STATUS_LABEL[x.status]}</Badge></span>}
      description={x.description ?? undefined} actions={actions} />
  );
}

function TestDialog({ x, onClose, onDone }: { x: Integration; onClose: () => void; onDone: () => void }) {
  const [event, setEvent] = useState(x.config.events?.[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<TestResult | null>(null);
  const [error, setError] = useState('');
  const send = async () => {
    setBusy(true); setError(''); setR(null);
    try { setR(await api<TestResult>('POST', `/integrations/${x.id}/test`, { event })); onDone(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog wide title="Send a test" onClose={onClose} description="Sends one real request now with the saved settings, using the most recent matching record (or clearly labelled test values if there is none).">
      <div className="stack">
        <div className="row">
          <ColoredSelect className="input compact" value={event} onChange={(e) => setEvent(e.target.value)} aria-label="Event to test">
            {(x.config.events ?? []).map((e) => <option key={e} value={e}>{e}</option>)}
          </ColoredSelect>
          <Button variant="primary" loading={busy} disabled={busy || !event} onClick={send}>Send test request</Button>
        </div>
        {error && <Alert>{error}</Alert>}
        {r && <TestResultView r={r} />}
      </div>
    </Dialog>
  );
}

function InboundSummary({ x }: { x: Integration }) {
  const c = x.config as unknown as InboundConfig;
  const [targets, setTargets] = useState<TargetField[]>([]);
  useEffect(() => { api<TargetField[]>('GET', '/integrations/inbound/fields').then(setTargets).catch(() => {}); }, []);
  const label = (n: string) => targets.find((t) => t.name === n)?.label ?? n;
  return (
    <Card title="What it does" label="Settings summary">
      <div className="stack">
        {x.publicKey && <AddressBox publicKey={x.publicKey} method={c.method ?? 'POST'} />}
        <ul className="ci-summary">
          <li><span>Type</span><strong>{KIND_LABEL[x.kind]} · creates or updates contacts</strong></li>
          <li><span>Accepts</span><strong>{c.method ?? 'POST'} · {IN_CONTENT_LABEL[c.contentType ?? 'any']}</strong></li>
          <li><span>Checked by</span><strong>{c.verification === 'hmac' ? 'Signature in X-CRM-Signature (within 5 minutes)' : `Secret key in the ${c.headerName} header`}{x.secretHints.signingSecret ? ` · secret ${x.secretHints.signingSecret}` : ''}</strong></li>
          <li><span>Fields</span><strong>{c.mappings?.length ? c.mappings.map((m) => `${label(m.target)} ← ${m.source !== undefined ? `${c.recordPath ? `${c.recordPath}.` : ''}${m.source}` : `“${m.value}”`}`).join(', ') : 'None mapped yet'}</strong></li>
          <li><span>Existing contact</span><strong>{ON_MATCH_LABEL[c.onMatch ?? 'fill']}</strong></li>
          <li><span>Last request</span><strong>{fmtWhen(x.lastExecutedAt)} · {x.successCount} processed, {x.failureCount} failed</strong></li>
        </ul>
      </div>
    </Card>
  );
}

function TryDialog({ x, onClose }: { x: Integration; onClose: () => void }) {
  const [r, setR] = useState<TryResult | null>(null);
  const [error, setError] = useState('');
  const [targets, setTargets] = useState<TargetField[]>([]);
  useEffect(() => {
    api<TargetField[]>('GET', '/integrations/inbound/fields').then(setTargets).catch(() => {});
    api<TryResult>('POST', `/integrations/${x.id}/test`, {}).then(setR).catch((e) => setError((e as Error).message));
  }, [x.id]);
  return (
    <Dialog wide title="Try the mapping" onClose={onClose} description="Runs the saved mapping on the last request received and shows what would happen. Nothing is saved.">
      {error && <Alert>{error}</Alert>}
      {!r && !error && <Skeleton height={80} />}
      {r && <TryResultView r={r} label={(n) => targets.find((t) => t.name === n)?.label ?? n} />}
    </Dialog>
  );
}
