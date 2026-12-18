'use client';
// "Send a webhook" wizard: 1 Setup, 2 Events, 3 Data, 4 Test, 5 Activate. Every step saves to the server;
// the first save creates a draft, so nothing typed is lost and the test sends the saved settings.
import { ColoredSelect } from '@/components/colored-select';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, Card, IconButton, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/client';
import {
  AUTH_SECRETS, DEFAULT_CONFIG, NO_VALUE, OPERATORS, newRow, payloadToRows, rowsToPayload, suggestRows,
  type EventInfo, type Integration, type MapRow, type Rule, type TestResult, type WebhookConfig,
} from '@/lib/integrations';
import { SecretInput, TestResultView } from './parts';

const STEPS = ['Setup', 'Events', 'Data', 'Test', 'Activate'];

export function WebhookWizard({ id: initialId }: { id?: string }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [id, setId] = useState(initialId ?? null);
  const [step, setStep] = useState(0);
  const [events, setEvents] = useState<EventInfo[] | null>(null);
  const [setup, setSetup] = useState<{ encryption: boolean; scheduler: boolean } | null>(null);
  const [loaded, setLoaded] = useState(!initialId);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [cfg, setCfg] = useState<WebhookConfig>(DEFAULT_CONFIG);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, string | null | undefined>>({});
  const [rows, setRows] = useState<MapRow[] | null>(null);
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [status, setStatus] = useState<Integration['status']>('draft');
  const [signing, setSigning] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [testEvent, setTestEvent] = useState('');

  useEffect(() => {
    api<EventInfo[]>('GET', '/integrations/events').then(setEvents).catch((e) => setError(e.message));
    api<{ encryption: boolean; scheduler: boolean }>('GET', '/integrations/setup').then(setSetup).catch(() => {});
    if (!initialId) return;
    api<Integration>('GET', `/integrations/${initialId}`).then((x) => {
      setName(x.name); setDescription(x.description ?? ''); setCfg({ ...DEFAULT_CONFIG, ...x.config }); setHints(x.secretHints); setStatus(x.status);
      const r = payloadToRows(x.config.payload);
      if (r) setRows(r); else { setJsonMode(true); setJsonText(JSON.stringify(x.config.payload, null, 2)); }
      setLoaded(true);
    }).catch((e) => setError(e.message));
  }, [initialId]);

  const firstEvent = useMemo(() => events?.find((e) => e.type === cfg.events[0]), [events, cfg.events]);
  const allFields = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of cfg.events) for (const f of events?.find((e) => e.type === t)?.fields ?? []) if (!seen.has(f.path)) seen.set(f.path, f.label);
    return [...seen].map(([path, label]) => ({ path, label }));
  }, [events, cfg.events]);

  const payload = (): unknown => {
    if (jsonMode) { try { return JSON.parse(jsonText); } catch { throw new ApiError(400, 'The JSON payload is not valid JSON'); } }
    return rows ? rowsToPayload(rows) : cfg.payload ?? undefined;
  };

  /** Saves everything typed so far. Creates the draft on the first save. */
  const save = async (): Promise<string | null> => {
    setError(''); setBusy(true);
    try {
      const config = { ...cfg, payload: payload() ?? undefined };
      const changedSecrets = Object.fromEntries(Object.entries(secrets).filter(([, v]) => v !== undefined));
      if (!id) {
        const r = await api<{ id: string; signingSecret: string | null }>('POST', '/integrations', { kind: 'webhook_out', name, description: description || null, config, secrets: changedSecrets });
        setId(r.id); setSigning(r.signingSecret);
        window.history.replaceState(null, '', `/settings/integrations/${r.id}/edit`);
        const x = await api<Integration>('GET', `/integrations/${r.id}`); setHints(x.secretHints);
        setSecrets({});
        return r.id;
      }
      await api('PATCH', `/integrations/${id}`, { name, description: description || null, config, secrets: changedSecrets });
      const x = await api<Integration>('GET', `/integrations/${id}`); setHints(x.secretHints);
      setSecrets({});
      return id;
    } catch (e) { setError((e as Error).message); return null; }
    finally { setBusy(false); }
  };

  const next = async () => {
    if (step === 0 && (!name.trim() || !cfg.url.trim())) { setError('Give the webhook a name and an address'); return; }
    if (step === 1 && cfg.events.length === 0) { setError('Choose at least one event'); return; }
    if (step === 1 && !rows && !jsonMode) setRows(suggestRows(firstEvent));
    if (await save()) setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const runTest = async () => {
    const saved = await save();
    if (!saved) return;
    setTesting(true); setTest(null);
    try { setTest(await api<TestResult>('POST', `/integrations/${saved}/test`, { event: testEvent || cfg.events[0] })); }
    catch (e) { setError((e as Error).message); }
    finally { setTesting(false); }
  };

  const finish = async (activate: boolean) => {
    const saved = await save();
    if (!saved) return;
    try {
      if (activate) await api('POST', `/integrations/${saved}/status`, { status: 'active' });
      toast(activate ? 'Webhook is active. It will send on every matching event.' : 'Saved as a draft.');
      router.push(`/settings/integrations/${saved}`);
    } catch (e) { setError((e as Error).message); }
  };

  if (!loaded || !events) return <Card><div className="stack-sm">{error ? <Alert>{error}</Alert> : Array.from({ length: 5 }, (_, i) => <Skeleton key={i} height={36} />)}</div></Card>;
  const set = (p: Partial<WebhookConfig>) => setCfg((c) => ({ ...c, ...p }));

  return (
    <>
      <PageHeader back={{ href: '/settings/integrations', label: 'Custom integrations' }} title={initialId ? `Edit “${name}”` : 'Send a webhook'}
        description="Send data from the CRM to another system whenever something happens here." />
      <ol className="steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? 'on' : i < step ? 'done' : undefined}>
            <button type="button" className="ci-step-btn" onClick={() => (i < step || id) && setStep(i)} disabled={i > step && !id} aria-current={i === step ? 'step' : undefined}>
              <span>{i < step ? <Icon name="check" size={12} /> : i + 1}</span>{s}
            </button>
          </li>
        ))}
      </ol>
      {setup && !setup.encryption && <Alert tone="warning">The server has no encryption key yet, so tokens, passwords and the signing secret cannot be saved. An admin adds INTEGRATIONS_ENCRYPTION_KEY in Vercel (see docs/integrations.md).</Alert>}
      {signing && (
        <Alert tone="info">
          <span className="stack-sm"><span>Signing secret, shown only now. The other system can use it to check each request came from this CRM (header X-CRM-Signature).</span><code className="ci-code">{signing}</code></span>
        </Alert>
      )}

      <Card>
        {step === 0 && (
          <div className="form">
            <div className="form-grid">
              <label className="field"><span>Integration name<span className="req">*</span></span><input className="input" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Send new contacts to the LMS" autoFocus /></label>
              <label className="field"><span>Description</span><input className="input" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" /></label>
            </div>
            <label className="field"><span>Destination address<span className="req">*</span></span>
              <input className="input" type="url" value={cfg.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/webhooks/crm" />
              <span className="hint">Must start with https://. Private and internal addresses are refused.</span>
            </label>
            <div className="form-grid">
              <label className="field"><span>HTTP method</span>
                <ColoredSelect className="input" value={cfg.method} onChange={(e) => set({ method: e.target.value as WebhookConfig['method'] })}><option>POST</option><option>PUT</option><option>PATCH</option></ColoredSelect>
              </label>
              <label className="field"><span>Content type</span>
                <ColoredSelect className="input" value={cfg.contentType} onChange={(e) => set({ contentType: e.target.value as WebhookConfig['contentType'] })}>
                  <option value="json">JSON</option><option value="form">Form data</option><option value="urlencoded">URL encoded</option>
                </ColoredSelect>
              </label>
              <label className="field"><span>Authentication</span>
                <ColoredSelect className="input" value={cfg.auth.type} onChange={(e) => set({ auth: { type: e.target.value as WebhookConfig['auth']['type'] } })}>
                  <option value="none">No authentication</option><option value="bearer">Bearer token</option><option value="api_key">API key</option>
                  <option value="basic">Basic authentication</option><option value="oauth2">OAuth 2.0 (client credentials or refresh token)</option>
                </ColoredSelect>
              </label>
            </div>
            <AuthFields cfg={cfg} set={set} hints={hints} secrets={secrets} setSecrets={setSecrets} />
            <HeaderRows cfg={cfg} set={set} hints={hints} secrets={secrets} setSecrets={setSecrets} />
          </div>
        )}

        {step === 1 && (
          <div className="form">
            <fieldset className="cf-fieldset">
              <legend className="ci-legend">Send when any of these happen<span className="req">*</span></legend>
              <div className="ci-events">
                {groupEvents(events).map(([group, list]) => (
                  <div key={group} className="ci-event-group">
                    <strong>{group}</strong>
                    {list.map((e) => (
                      <label key={e.type} className="cf-check" title={e.description}>
                        <input type="checkbox" checked={cfg.events.includes(e.type)} onChange={(x) => set({ events: x.target.checked ? [...cfg.events, e.type] : cfg.events.filter((t) => t !== e.type) })} />
                        <span>{e.label}</span>
                      </label>
                    ))}
                  </div>
                ))}
              </div>
              <p className="muted small">Only events the CRM can really detect are listed.</p>
            </fieldset>
            <Conditions cfg={cfg} set={set} fields={allFields} />
            <label className="cf-check"><input type="checkbox" checked={cfg.includeImports} onChange={(e) => set({ includeImports: e.target.checked })} /><span>Also send for records created or changed by CSV imports (one import can be thousands of records)</span></label>
          </div>
        )}

        {step === 2 && (
          <Mapping rows={rows} setRows={setRows} fields={allFields} jsonMode={jsonMode} setJsonMode={setJsonMode} jsonText={jsonText} setJsonText={setJsonText}
            event={cfg.events[0]} payload={payload} firstEvent={firstEvent} contentType={cfg.contentType} />
        )}

        {step === 3 && (
          <div className="form">
            <p>Sends one real request to <strong className="ci-break">{cfg.url}</strong> now, using the most recent matching record (or clearly labelled test values if there is none). The other system's real answer is shown below.</p>
            <div className="toolbar">
              {cfg.events.length > 1 && (
                <ColoredSelect className="input w-select" value={testEvent || cfg.events[0]} onChange={(e) => setTestEvent(e.target.value)} aria-label="Event to test">
                  {cfg.events.map((t) => <option key={t} value={t}>{events.find((e) => e.type === t)?.label ?? t}</option>)}
                </ColoredSelect>
              )}
              <Button variant="primary" icon="link" loading={testing || busy} onClick={runTest}>Send test webhook</Button>
            </div>
            {test && <TestResultView r={test} />}
          </div>
        )}

        {step === 4 && (
          <div className="form">
            <p>{status === 'active' ? 'This webhook is active. Saving keeps it running with the new settings.' : 'Activate to start sending on every matching event, or keep it as a draft for now.'}</p>
            <ul className="ci-summary">
              <li><span>Sends to</span><strong className="ci-break">{cfg.method} {cfg.url}</strong></li>
              <li><span>When</span><strong>{cfg.events.map((t) => events.find((e) => e.type === t)?.label ?? t).join(', ')}</strong></li>
              <li><span>Conditions</span><strong>{cfg.conditions?.rules.length ? `${cfg.conditions.rules.length} (${cfg.conditions.match === 'all' ? 'all must match' : 'any can match'})` : 'None'}</strong></li>
              <li><span>If it fails</span><strong>Tries up to {cfg.retry.maxAttempts} times, first retry after {cfg.retry.baseSeconds} seconds, then doubling</strong></li>
            </ul>
            <details className="ci-details">
              <summary>Delivery settings</summary>
              <div className="form-grid">
                <label className="field"><span>Attempts (1 to 15)</span><input className="input" type="number" min={1} max={15} value={cfg.retry.maxAttempts} onChange={(e) => set({ retry: { ...cfg.retry, maxAttempts: Number(e.target.value) } })} /></label>
                <label className="field"><span>First retry after (seconds)</span><input className="input" type="number" min={10} max={3600} value={cfg.retry.baseSeconds} onChange={(e) => set({ retry: { ...cfg.retry, baseSeconds: Number(e.target.value) } })} /></label>
                <label className="field"><span>Time limit (seconds, up to 30)</span><input className="input" type="number" min={1} max={30} value={cfg.timeoutSeconds} onChange={(e) => set({ timeoutSeconds: Number(e.target.value) })} /></label>
                <label className="field"><span>Counts as success</span><input className="input" value={cfg.successCodes} onChange={(e) => set({ successCodes: e.target.value })} placeholder="2xx or 200, 201" /></label>
              </div>
              <label className="cf-check"><input type="checkbox" checked={cfg.sign} onChange={(e) => set({ sign: e.target.checked })} /><span>Sign each request (X-CRM-Signature header)</span></label>
            </details>
          </div>
        )}

        {error && <Alert>{error}</Alert>}
        <div className="form-actions ci-actions">
          {step > 0 && <Button onClick={() => setStep((s) => s - 1)} icon="chevronLeft">Back</Button>}
          <span className="topbar-spacer" />
          {step < STEPS.length - 1 && <Button variant="primary" loading={busy} onClick={next}>{step === 3 ? 'Continue' : 'Save and continue'}</Button>}
          {step === STEPS.length - 1 && (
            <>
              {status !== 'active' && <Button loading={busy} onClick={() => finish(false)}>Save as draft</Button>}
              <Button variant="primary" loading={busy} onClick={() => finish(true)}>{status === 'active' ? 'Save changes' : 'Activate'}</Button>
            </>
          )}
        </div>
      </Card>
    </>
  );
}

const GROUP: Record<string, string> = { contact: 'Contacts', lead: 'Leads', deal: 'Deals', school_branch: 'School branches', school_group: 'School groups' };
function groupEvents(list: EventInfo[]): [string, EventInfo[]][] {
  const m = new Map<string, EventInfo[]>();
  for (const e of list) m.set(GROUP[e.objectType] ?? e.objectType, [...(m.get(GROUP[e.objectType] ?? e.objectType) ?? []), e]);
  return [...m];
}

type AuthAndHeaders = Pick<WebhookConfig, 'auth' | 'headers'>;
export interface SecretProps { cfg: AuthAndHeaders; set: (p: Partial<AuthAndHeaders>) => void; hints: Record<string, string>; secrets: Record<string, string | null | undefined>; setSecrets: (f: (s: Record<string, string | null | undefined>) => Record<string, string | null | undefined>) => void }

export function AuthFields({ cfg, set, hints, secrets, setSecrets }: SecretProps) {
  const a = cfg.auth;
  const setA = (p: Partial<WebhookConfig['auth']>) => set({ auth: { ...a, ...p } });
  return (
    <div className="form-grid">
      {a.type === 'api_key' && (
        <>
          <label className="field"><span>Send the key as</span>
            <ColoredSelect className="input" value={a.apiKeyIn ?? 'header'} onChange={(e) => setA({ apiKeyIn: e.target.value as 'header' | 'query' })}><option value="header">Header</option><option value="query">Query parameter</option></ColoredSelect>
          </label>
          <label className="field"><span>{a.apiKeyIn === 'query' ? 'Parameter' : 'Header'} name<span className="req">*</span></span><input className="input" value={a.apiKeyName ?? ''} onChange={(e) => setA({ apiKeyName: e.target.value })} placeholder="X-API-Key" /></label>
        </>
      )}
      {a.type === 'basic' && <label className="field"><span>User name<span className="req">*</span></span><input className="input" value={a.username ?? ''} onChange={(e) => setA({ username: e.target.value })} autoComplete="off" /></label>}
      {a.type === 'oauth2' && (
        <>
          <label className="field"><span>Token address<span className="req">*</span></span><input className="input" type="url" value={a.tokenUrl ?? ''} onChange={(e) => setA({ tokenUrl: e.target.value })} placeholder="https://auth.example.com/oauth/token" /></label>
          <label className="field"><span>Client ID<span className="req">*</span></span><input className="input" value={a.clientId ?? ''} onChange={(e) => setA({ clientId: e.target.value })} autoComplete="off" /></label>
          <label className="field"><span>Scope</span><input className="input" value={a.scope ?? ''} onChange={(e) => setA({ scope: e.target.value })} placeholder="Optional" /></label>
        </>
      )}
      {a.type === 'custom' && <CustomAuthHeaders a={a} setA={setA} hints={hints} secrets={secrets} setSecrets={setSecrets} />}
      {AUTH_SECRETS[a.type].map((s) => (
        <SecretInput key={s.key} label={s.label} hint={hints[s.key]} value={secrets[s.key]} onChange={(v) => setSecrets((x) => ({ ...x, [s.key]: v }))} />
      ))}
    </div>
  );
}

export /** Custom authentication: header names the other system expects, each with a secret value. */
function CustomAuthHeaders({ a, setA, hints, secrets, setSecrets }: { a: WebhookConfig['auth']; setA: (p: Partial<WebhookConfig['auth']>) => void } & Pick<SecretProps, 'hints' | 'secrets' | 'setSecrets'>) {
  const names = a.customHeaders ?? [];
  return (
    <div className="stack-sm ci-span">
      <span className="ci-legend">Authentication headers</span>
      {names.map((n, i) => (
        <div key={i} className="ci-header-row">
          <input className="input" value={n} onChange={(e) => setA({ customHeaders: names.map((x, j) => (j === i ? e.target.value : x)) })} placeholder="Header name, for example X-Client-Token" aria-label="Authentication header name" />
          <SecretInput label={`Value of ${n || 'header'}`} hideLabel hint={hints[`custom:${n}`]} value={secrets[`custom:${n}`]} onChange={(v) => setSecrets((x) => ({ ...x, [`custom:${n}`]: v }))} />
          <IconButton icon="trash" size="sm" label={`Remove header ${n}`} onClick={() => setA({ customHeaders: names.filter((_, j) => j !== i) })} />
        </div>
      ))}
      <div><Button size="sm" icon="plus" onClick={() => setA({ customHeaders: [...names, ''] })}>Add authentication header</Button></div>
    </div>
  );
}

export function HeaderRows({ cfg, set, hints, secrets, setSecrets, placeholder = 'Value, can use {{record.email}}' }: SecretProps & { placeholder?: string }) {
  const hs = cfg.headers;
  const upd = (i: number, p: Partial<WebhookConfig['headers'][number]>) => set({ headers: hs.map((h, j) => (j === i ? { ...h, ...p } : h)) });
  return (
    <div className="stack-sm">
      <span className="ci-legend">Custom headers</span>
      {hs.length === 0 && <p className="muted small">None. Add headers the other system asks for.</p>}
      {hs.map((h, i) => (
        <div key={i} className="ci-header-row">
          <input className="input" value={h.name} onChange={(e) => upd(i, { name: e.target.value })} placeholder="Header name" aria-label="Header name" />
          {h.secret
            ? <SecretInput label="Value" hideLabel hint={hints[`header:${h.name}`]} value={secrets[`header:${h.name}`]} onChange={(v) => setSecrets((x) => ({ ...x, [`header:${h.name}`]: v }))} />
            : <input className="input" value={h.value ?? ''} onChange={(e) => upd(i, { value: e.target.value })} placeholder={placeholder} aria-label="Header value" />}
          <label className="cf-check small"><input type="checkbox" checked={!!h.secret} onChange={(e) => upd(i, { secret: e.target.checked, value: e.target.checked ? undefined : '' })} />Secret</label>
          <IconButton icon="trash" size="sm" label={`Remove header ${h.name}`} onClick={() => set({ headers: hs.filter((_, j) => j !== i) })} />
        </div>
      ))}
      <div><Button size="sm" icon="plus" onClick={() => set({ headers: [...hs, { name: '', value: '' }] })}>Add header</Button></div>
    </div>
  );
}

function Conditions({ cfg, set, fields }: { cfg: WebhookConfig; set: (p: Partial<WebhookConfig>) => void; fields: { path: string; label: string }[] }) {
  const g = cfg.conditions ?? { match: 'all' as const, rules: [] };
  const setG = (p: Partial<typeof g>) => { const n = { ...g, ...p }; set({ conditions: n.rules.length ? n : null }); };
  const upd = (i: number, p: Partial<Rule>) => setG({ rules: g.rules.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  return (
    <div className="stack-sm">
      <span className="ci-legend">Only send when (optional)</span>
      {g.rules.length > 1 && (
        <div className="segmented" role="group" aria-label="How conditions combine">
          <button type="button" aria-pressed={g.match === 'all'} onClick={() => setG({ match: 'all' })}>All must match (AND)</button>
          <button type="button" aria-pressed={g.match === 'any'} onClick={() => setG({ match: 'any' })}>Any can match (OR)</button>
        </div>
      )}
      {g.rules.map((r, i) => (
        <div key={i} className="ci-rule">
          <ColoredSelect className="input" value={r.field} onChange={(e) => upd(i, { field: e.target.value })} aria-label="Field">
            {fields.filter((f) => !f.path.startsWith('event.')).map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
          </ColoredSelect>
          <ColoredSelect className="input" value={r.op} onChange={(e) => upd(i, { op: e.target.value })} aria-label="Condition">
            {OPERATORS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </ColoredSelect>
          {!NO_VALUE.has(r.op) ? <input className="input" value={String(r.value ?? '')} onChange={(e) => upd(i, { value: e.target.value })} placeholder="Value" aria-label="Value" /> : <span />}
          <IconButton icon="trash" size="sm" label="Remove condition" onClick={() => setG({ rules: g.rules.filter((_, j) => j !== i) })} />
        </div>
      ))}
      <div><Button size="sm" icon="plus" disabled={fields.length === 0} onClick={() => setG({ rules: [...g.rules, { field: fields.find((f) => f.path.startsWith('record.'))?.path ?? fields[0].path, op: 'equals', value: '' }] })}>Add condition</Button></div>
      {fields.length === 0 && <p className="muted small">Choose an event first.</p>}
    </div>
  );
}

function Mapping({ rows, setRows, fields, jsonMode, setJsonMode, jsonText, setJsonText, event, payload, firstEvent, contentType }: {
  rows: MapRow[] | null; setRows: (r: MapRow[] | null) => void; fields: { path: string; label: string }[]; jsonMode: boolean; setJsonMode: (v: boolean) => void;
  jsonText: string; setJsonText: (v: string) => void; event: string; payload: () => unknown; firstEvent?: EventInfo; contentType: string;
}) {
  const [preview, setPreview] = useState<{ payload: unknown; isTestData: boolean } | null>(null);
  const [perr, setPerr] = useState('');
  const list = rows ?? [];
  const upd = (id: number, p: Partial<MapRow>) => setRows(list.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const move = (i: number, j: number) => { const c = [...list]; [c[i], c[j]] = [c[j], c[i]]; setRows(c); };
  const doPreview = async () => {
    setPerr('');
    try { setPreview(await api('POST', '/integrations/preview', { event, payload: payload() })); } catch (e) { setPerr((e as Error).message); }
  };
  return (
    <div className="form">
      <div className="toolbar">
        <div className="segmented" role="group" aria-label="Editor">
          <button type="button" aria-pressed={!jsonMode} onClick={() => {
            if (!jsonMode) return;
            try { const r = payloadToRows(JSON.parse(jsonText)); if (!r) { setPerr('This JSON cannot be shown as rows (it has lists of objects or a top-level list). Keep editing it as JSON.'); return; } setRows(r); setJsonMode(false); }
            catch { setPerr('The JSON is not valid'); }
          }}>Field mapping</button>
          <button type="button" aria-pressed={jsonMode} onClick={() => { if (jsonMode) return; setJsonText(JSON.stringify(rowsToPayload(list), null, 2)); setJsonMode(true); }}>Custom JSON</button>
        </div>
        <span className="topbar-spacer" />
        {!jsonMode && <Button size="sm" onClick={() => setRows(suggestRows(firstEvent))}>Suggest mapping again</Button>}
      </div>
      {!jsonMode ? (
        <>
          <p className="muted small">Each row is one field the other system receives. Use dots for nested objects (data.email) and numbers for lists (tags.0).{contentType !== 'json' && ' Nested fields are sent as data[email].'}</p>
          <div className="ci-map">
            <div className="ci-map-head" aria-hidden><span>Field name they receive</span><span>Value</span><span /></div>
            {list.map((r, i) => (
              <div key={r.id} className="ci-map-row">
                <input className="input" value={r.key} onChange={(e) => upd(r.id, { key: e.target.value })} aria-label="Outgoing field name" placeholder="first_name" />
                <div className="ci-map-value">
                  <ColoredSelect className="input" value={r.kind} onChange={(e) => upd(r.id, { kind: e.target.value as MapRow['kind'], value: e.target.value === 'field' ? fields[0]?.path ?? '' : '' })} aria-label="Value type">
                    <option value="field">CRM field</option><option value="static">Fixed value</option><option value="template">Text with variables</option>
                  </ColoredSelect>
                  {r.kind === 'field'
                    ? <ColoredSelect className="input" value={r.value} onChange={(e) => upd(r.id, { value: e.target.value })} aria-label="CRM field">
                        {!fields.some((f) => f.path === r.value) && <option value={r.value}>{r.value}</option>}
                        {fields.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
                      </ColoredSelect>
                    : <input className="input" value={r.value} onChange={(e) => upd(r.id, { value: e.target.value })} aria-label="Value" placeholder={r.kind === 'template' ? 'Hello {{record.firstName}}' : 'Value'} />}
                </div>
                <div className="cf-row-actions">
                  <IconButton size="sm" icon="chevronDown" className="flip" disabled={i === 0} label="Move up" onClick={() => move(i, i - 1)} />
                  <IconButton size="sm" icon="chevronDown" disabled={i === list.length - 1} label="Move down" onClick={() => move(i, i + 1)} />
                  <IconButton size="sm" icon="trash" label={`Remove ${r.key}`} onClick={() => setRows(list.filter((x) => x.id !== r.id))} />
                </div>
              </div>
            ))}
          </div>
          <div><Button size="sm" icon="plus" onClick={() => setRows([...list, newRow({ key: '', kind: 'field', value: fields[0]?.path ?? '' })])}>Add field</Button></div>
        </>
      ) : (
        <label className="field"><span>Payload (JSON). Put variables in double braces, for example {'{{record.email}}'}.</span>
          <textarea className="input cf-textarea ci-json" rows={16} spellCheck={false} value={jsonText} onChange={(e) => setJsonText(e.target.value)} />
        </label>
      )}
      <details className="ci-details">
        <summary>Variables you can use</summary>
        <ul className="ci-vars">{fields.map((f) => <li key={f.path}><code>{`{{${f.path}}}`}</code> {f.label}</li>)}</ul>
      </details>
      <div><Button size="sm" icon="eye" onClick={doPreview}>Preview payload</Button></div>
      {perr && <Alert>{perr}</Alert>}
      {preview && (
        <div className="stack-sm">
          {preview.isTestData ? <Badge tone="warning">Test values: there is no record of this type yet</Badge> : <Badge tone="info">Filled with your most recent record</Badge>}
          <pre className="ci-pre">{JSON.stringify(preview.payload, null, 2)}</pre>
        </div>
      )}
    </div>
  );
}
