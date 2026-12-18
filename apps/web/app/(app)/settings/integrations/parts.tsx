'use client';
import { ColoredSelect } from '@/components/colored-select';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Dialog, EmptyState, Skeleton, useFeedback } from '@/components/ui';
import { api } from '@/lib/client';
import { EXEC_LABEL, EXEC_TONE, fmtWhen, type Execution, type TestResult } from '@/lib/integrations';
import '@/components/integrations.css';

/** A secret field: shows "saved ••••1a2b" instead of the value; typing replaces it, Clear removes it. */
export function SecretInput({ label, hint, value, onChange, hideLabel }: { label: string; hint?: string; value: string | null | undefined; onChange: (v: string | null | undefined) => void; hideLabel?: boolean }) {
  const removing = value === null;
  return (
    <label className="field">
      {!hideLabel && <span>{label}</span>}
      <span className="ci-secret">
        <input className="input" type="password" autoComplete="new-password" value={value ?? ''} aria-label={hideLabel ? label : undefined}
          placeholder={removing ? 'Will be removed on save' : hint ? `Saved (${hint}). Type to replace` : 'Not set'} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)} />
        {hint && !removing && value === undefined && <button type="button" className="link-btn" onClick={() => onChange(null)}>Clear</button>}
        {removing && <button type="button" className="link-btn" onClick={() => onChange(undefined)}>Keep</button>}
      </span>
    </label>
  );
}

const pretty = (body: unknown) => {
  if (typeof body !== 'string') return JSON.stringify(body, null, 2);
  try { return JSON.stringify(JSON.parse(body), null, 2); } catch { return body; }
};

export function TestResultView({ r }: { r: TestResult }) {
  return (
    <div className="stack-sm" aria-live="polite">
      <Alert tone={r.ok ? 'success' : 'danger'}>
        {r.ok ? `Success: the other system answered ${r.status} in ${r.durationMs} ms.` : `Failed${r.status ? ` (${r.status})` : ''}: ${r.error ?? 'no answer'}`}
      </Alert>
      {r.isTestData && <Badge tone="warning">Sent with test values: there is no record of this type yet</Badge>}
      <HttpPanels request={r.request} response={r.response} status={r.status} durationMs={r.durationMs} />
    </div>
  );
}

export function HttpPanels({ request, response, status, durationMs, responseTitle = 'Response' }: { request: { method?: string | null; url?: string | null; headers?: Record<string, string>; body?: unknown } | null; response: { headers?: Record<string, string>; body?: string; truncated?: boolean } | null; status: number | null; durationMs: number | null; responseTitle?: string }) {
  const { toast } = useFeedback();
  return (
    <div className="ci-http">
      <details open className="ci-details">
        <summary>Request{request?.method ? `: ${request.method} ${request.url ?? ''}` : ''}</summary>
        {request?.headers && <pre className="ci-pre">{Object.entries(request.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}</pre>}
        {request?.body !== undefined && request?.body !== null && (
          <>
            <pre className="ci-pre">{pretty(request.body)}</pre>
            <Button size="sm" onClick={async () => { await navigator.clipboard.writeText(pretty(request.body)); toast('Request payload copied.'); }}>Copy request payload</Button>
          </>
        )}
      </details>
      <details open className="ci-details">
        <summary>{responseTitle}{status ? `: ${status}` : ''}{durationMs !== null ? ` in ${durationMs} ms` : ''}</summary>
        {!response && <p className="muted small">No answer was received.</p>}
        {response?.headers && <pre className="ci-pre">{Object.entries(response.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}</pre>}
        {response && <pre className="ci-pre">{pretty(response.body ?? '') || '(empty body)'}</pre>}
        {response?.truncated && <p className="muted small">The answer was longer than 1 MB; only the start was kept.</p>}
      </details>
    </div>
  );
}

/** Full debugging view of one execution, with Retry now and Replay. */
export function ExecutionDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [x, setX] = useState<Execution | null>(null);
  const [error, setError] = useState('');
  const { toast } = useFeedback();
  useEffect(() => {
    let live = true;
    api<Execution>('GET', `/integrations/executions/${id}`).then((v) => live && setX(v)).catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [id]);
  const act = async (fn: () => Promise<unknown>, done: string) => { try { await fn(); toast(done); onChanged(); onClose(); } catch (e) { toast((e as Error).message, 'danger'); } };
  return (
    <Dialog wide title="Execution details" onClose={onClose} description={<code className="ci-code">{id}</code>}>
      {error && <Alert>{error}</Alert>}
      {x && (
        <div className="stack">
          <ul className="ci-summary">
            <li><span>Status</span><strong><Badge tone={EXEC_TONE[x.status]}>{EXEC_LABEL[x.status]}</Badge>{x.isTest && <> <Badge>Test</Badge></>}</strong></li>
            <li><span>Event</span><strong>{x.direction === 'in' ? `Request received${(x.request as { eventId?: string } | null)?.eventId ? ` (event ${(x.request as { eventId?: string }).eventId})` : ''}` : `${x.eventType ?? '-'}${x.eventId ? ` (event ${x.eventId})` : ''}`}</strong></li>
            <li><span>When</span><strong>{fmtWhen(x.createdAt)}</strong></li>
            <li><span>Attempt</span><strong>{x.attempt}</strong></li>
            {x.error && <li><span>Error</span><strong className="ci-error">{x.error}</strong></li>}
            {x.direction === 'in' && inResult(x)}
          </ul>
          {x.direction === 'in'
            ? <HttpPanels request={{ method: x.method, url: x.url, ...(x.request ?? {}) }} response={x.responseStatus ? { body: JSON.stringify({ answered: x.responseStatus, ...(x.response ?? {}) }) } : null} status={x.responseStatus} durationMs={x.durationMs} responseTitle="What the CRM did" />
            : <HttpPanels request={{ method: x.method, url: x.url, ...(x.request ?? {}) }} response={x.response ?? null} status={x.responseStatus} durationMs={x.durationMs} />}
          <div className="form-actions">
            {x.jobId && (x.status === 'failed' || x.status === 'abandoned' || x.status === 'retrying') && (
              <Button variant="primary" onClick={() => act(() => api('POST', `/integrations/jobs/${x.jobId}/retry`), 'Queued. It will be sent in a moment.')}>Retry now</Button>
            )}
            {x.jobId && !x.isTest && <Button onClick={() => act(() => api('POST', `/integrations/executions/${x.id}/replay`), 'Replay queued.')}>{x.direction === 'in' ? 'Process again' : 'Replay event'}</Button>}
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** For a received request: what happened in the CRM, with a link to the contact. */
function inResult(x: Execution) {
  const r = (x.response ?? {}) as { summary?: string; recordId?: string; action?: string };
  if (!r.summary) return null;
  return <li><span>Result</span><strong>{r.summary}{r.recordId && r.action !== 'skipped' ? <> · <Link href={`/records/contacts/${r.recordId}`}>Open contact</Link></> : null}</strong></li>;
}

type Filter = { status: string; from: string; to: string; q: string };
const PAGE = 50;

/** Execution history with filters (status, dates, event or ID) and "Load older"; one integration or all of them. */
export function ExecutionHistory({ integrationId, names, refreshKey = 0, onChanged }: { integrationId?: string; names?: Record<string, string>; refreshKey?: number; onChanged?: () => void }) {
  const [f, setF] = useState<Filter>({ status: '', from: '', to: '', q: '' });
  const [list, setList] = useState<Execution[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const query = useCallback((before?: string) => {
    const p = new URLSearchParams({ limit: String(PAGE) });
    if (integrationId) p.set('integrationId', integrationId);
    if (f.status) p.set('status', f.status);
    if (f.from) p.set('from', new Date(`${f.from}T00:00:00`).toISOString());
    if (f.to) p.set('to', new Date(`${f.to}T23:59:59.999`).toISOString());
    if (f.q.trim()) p.set('q', f.q.trim());
    if (before) p.set('before', before);
    return api<Execution[]>('GET', `/integrations/executions?${p}`);
  }, [integrationId, f]);

  useEffect(() => {
    let live = true;
    setError('');
    const t = setTimeout(() => {
      query().then((r) => { if (live) { setList(r); setMore(r.length === PAGE); } }).catch((e) => live && setError((e as Error).message));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [query, refreshKey, tick]);

  const older = async () => {
    if (!list?.length) return;
    try { const r = await query(list[list.length - 1].createdAt); setList([...list, ...r]); setMore(r.length === PAGE); } catch (e) { setError((e as Error).message); }
  };
  const set = (p: Partial<Filter>) => setF((x) => ({ ...x, ...p }));

  return (
    <div className="stack-sm">
      <div className="toolbar">
        <ColoredSelect className="input compact" value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Status">
          <option value="">All statuses</option>
          {Object.entries(EXEC_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </ColoredSelect>
        <label className="ci-date"><span className="muted small">From</span><input className="input compact" type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} /></label>
        <label className="ci-date"><span className="muted small">To</span><input className="input compact" type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} /></label>
        <input className="input grow" type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Event (contact.created) or execution ID" aria-label="Search by event or execution ID" />
        <Button size="sm" onClick={() => { setTick((n) => n + 1); onChanged?.(); }}>Refresh</Button>
      </div>
      {error && <Alert onRetry={() => setTick((n) => n + 1)}>{error}</Alert>}
      {!list && !error && <div className="stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={32} />)}</div>}
      {list && list.length === 0 && <EmptyState icon="info" title="Nothing here yet">Every send, test and retry appears here with the full request and answer.</EmptyState>}
      {list && list.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>When</th>{names && <th>Integration</th>}<th>Event</th><th>Status</th><th>Answer</th><th>Attempt</th><th><span className="sr-only">Details</span></th></tr></thead>
            <tbody>
              {list.map((x) => (
                <tr key={x.id}>
                  <td>{fmtWhen(x.createdAt)}</td>
                  {names && <td>{names[x.integrationId] ?? 'Deleted integration'}</td>}
                  <td>{x.direction === 'in' ? 'Request received' : <code className="ci-code">{x.eventType ?? '-'}</code>}</td>
                  <td><Badge tone={EXEC_TONE[x.status]}>{EXEC_LABEL[x.status]}</Badge>{x.isTest && <> <Badge>Test</Badge></>}</td>
                  <td>{x.responseStatus ?? (x.error ? <span className="ci-error" title={x.error}>No answer</span> : '-')}{x.durationMs !== null ? <span className="muted small"> · {x.durationMs} ms</span> : null}</td>
                  <td>{x.attempt}</td>
                  <td><button type="button" className="link-btn" onClick={() => setOpen(x.id)}>Details</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more && <div><Button size="sm" onClick={older}>Load older</Button></div>}
      {open && <ExecutionDialog id={open} onClose={() => setOpen(null)} onChanged={() => { setTick((n) => n + 1); onChanged?.(); }} />}
    </div>
  );
}
