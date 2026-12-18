'use client';
// "Connect an API endpoint" wizard: 1 Connection, 2 Requests, 3 Activate. Every step saves to the server; the
// first save creates a draft. Tests always send the saved settings for real and show the real answer.
import { ColoredSelect } from '@/components/colored-select';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, Card, IconButton, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { api } from '@/lib/client';
import {
  AUTH_LABEL, DEFAULT_API, fieldNameFor, inputNamesIn, newApiRequest, pathParamNames,
  type ApiConfig, type ApiRequest, type ApiTestResult, type AuthType, type Integration, type NameValue,
} from '@/lib/integrations';
import { HttpPanels } from './parts';
import { AuthFields, HeaderRows } from './webhook-wizard';

const STEPS = ['Connection', 'Requests', 'Activate'];
const METHODS: ApiRequest['method'][] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export function ApiWizard({ id: initialId }: { id?: string }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [id, setId] = useState(initialId ?? null);
  const [step, setStep] = useState(0);
  const [setup, setSetup] = useState<{ encryption: boolean } | null>(null);
  const [loaded, setLoaded] = useState(!initialId);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [cfg, setCfg] = useState<ApiConfig>(DEFAULT_API);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, string | null | undefined>>({});
  const [status, setStatus] = useState<Integration['status']>('draft');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    api<{ encryption: boolean }>('GET', '/integrations/setup').then(setSetup).catch(() => {});
    if (!initialId) return;
    api<Integration>('GET', `/integrations/${initialId}`).then((x) => {
      const c = x.config as unknown as Partial<ApiConfig>;
      setName(x.name); setDescription(x.description ?? ''); setCfg({ ...DEFAULT_API, ...c, version: { ...DEFAULT_API.version, ...(c.version ?? {}) }, retry: { ...DEFAULT_API.retry, ...(c.retry ?? {}) } });
      setHints(x.secretHints); setStatus(x.status); setCurrent(c.requests?.[0]?.id ?? null); setLoaded(true);
      if (new URLSearchParams(window.location.search).get('step') === 'requests') setStep(1);
    }).catch((e) => setError(e.message));
  }, [initialId]);

  const set = (p: Partial<ApiConfig>) => setCfg((c) => ({ ...c, ...p }));

  /** Saves everything typed so far and reloads the stored version (it carries the real test results). */
  const save = async (): Promise<string | null> => {
    setError(''); setBusy(true);
    try {
      const changed = Object.fromEntries(Object.entries(secrets).filter(([, v]) => v !== undefined));
      let saved = id;
      if (!saved) {
        const r = await api<{ id: string }>('POST', '/integrations', { kind: 'api', name, description: description || null, config: cfg, secrets: changed });
        saved = r.id; setId(r.id);
        window.history.replaceState(null, '', `/settings/integrations/${r.id}/edit`);
      } else {
        await api('PATCH', `/integrations/${saved}`, { name, description: description || null, config: cfg, secrets: changed });
      }
      const x = await api<Integration>('GET', `/integrations/${saved}`);
      setHints(x.secretHints); setSecrets({});
      setCfg((c) => ({ ...c, requests: (x.config as unknown as ApiConfig).requests }));
      return saved;
    } catch (e) { setError((e as Error).message); return null; }
    finally { setBusy(false); }
  };

  const next = async () => {
    if (step === 0 && (!name.trim() || !cfg.baseUrl.trim())) { setError('Give the connection a name and a base address'); return; }
    if (await save()) {
      if (step === 0 && cfg.requests.length === 0) { const r = newApiRequest(); set({ requests: [r] }); setCurrent(r.id); }
      setStep((s) => Math.min(s + 1, STEPS.length - 1));
    }
  };

  const finish = async (activate: boolean) => {
    const saved = await save();
    if (!saved) return;
    try {
      if (activate) await api('POST', `/integrations/${saved}/status`, { status: 'active' });
      toast(activate ? 'Connection is active. Its saved requests can now be used.' : 'Saved as a draft.');
      router.push(`/settings/integrations/${saved}`);
    } catch (e) { setError((e as Error).message); }
  };

  if (!loaded) return <Card><div className="stack-sm">{error ? <Alert>{error}</Alert> : Array.from({ length: 5 }, (_, i) => <Skeleton key={i} height={36} />)}</div></Card>;
  const req = cfg.requests.find((r) => r.id === current) ?? null;
  const setReq = (p: Partial<ApiRequest>) => set({ requests: cfg.requests.map((r) => (r.id === current ? { ...r, ...p } : r)) });

  return (
    <>
      <PageHeader back={{ href: '/settings/integrations', label: 'Custom integrations' }} title={initialId ? `Edit “${name}”` : 'Connect an API endpoint'}
        description="Connect to another system's API, then save and test the requests the CRM can make to it." />
      <ol className="steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? 'on' : i < step ? 'done' : undefined}>
            <button type="button" className="ci-step-btn" onClick={() => (i < step || id) && setStep(i)} disabled={i > step && !id} aria-current={i === step ? 'step' : undefined}>
              <span>{i < step ? <Icon name="check" size={12} /> : i + 1}</span>{s}
            </button>
          </li>
        ))}
      </ol>
      {setup && !setup.encryption && <Alert tone="warning">The server has no encryption key yet, so tokens and passwords cannot be saved. An admin adds INTEGRATIONS_ENCRYPTION_KEY in Vercel (see docs/integrations.md).</Alert>}

      <Card>
        {step === 0 && (
          <div className="form">
            <div className="form-grid">
              <label className="field"><span>Connection name<span className="req">*</span></span><input className="input" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Teacher platform API" autoFocus /></label>
              <label className="field"><span>Description</span><input className="input" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" /></label>
            </div>
            <label className="field"><span>Base address<span className="req">*</span></span>
              <input className="input" type="url" value={cfg.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} placeholder="https://api.example.com/v1" />
              <span className="hint">Every request's path is added to this. Must start with https://; private and internal addresses are refused.</span>
            </label>
            <div className="form-grid">
              <label className="field"><span>API version (optional)</span>
                <ColoredSelect className="input" value={cfg.version.in} onChange={(e) => set({ version: { ...cfg.version, in: e.target.value as ApiConfig['version']['in'] } })}>
                  <option value="none">Not sent</option><option value="path">Added to the address</option><option value="header">Sent as a header</option><option value="query">Sent as a query parameter</option>
                </ColoredSelect>
              </label>
              {cfg.version.in !== 'none' && <label className="field"><span>Version</span><input className="input" value={cfg.version.value} onChange={(e) => set({ version: { ...cfg.version, value: e.target.value } })} placeholder="v2 or 2024-06-01" /></label>}
              {(cfg.version.in === 'header' || cfg.version.in === 'query') && <label className="field"><span>{cfg.version.in === 'header' ? 'Header name' : 'Parameter name'}</span><input className="input" value={cfg.version.name} onChange={(e) => set({ version: { ...cfg.version, name: e.target.value } })} placeholder={cfg.version.in === 'header' ? 'Api-Version' : 'version'} /></label>}
            </div>
            <div className="form-grid">
              <label className="field"><span>Authentication</span>
                <ColoredSelect className="input" value={cfg.auth.type} onChange={(e) => set({ auth: { type: e.target.value as AuthType, ...(e.target.value === 'custom' ? { customHeaders: [''] } : {}) } })}>
                  {(Object.keys(AUTH_LABEL) as AuthType[]).map((k) => <option key={k} value={k}>{AUTH_LABEL[k]}</option>)}
                </ColoredSelect>
                <span className="hint">Set once here; every request below uses it.</span>
              </label>
            </div>
            <AuthFields cfg={cfg} set={set} hints={hints} secrets={secrets} setSecrets={setSecrets} />
            <HeaderRows cfg={cfg} set={set} hints={hints} secrets={secrets} setSecrets={setSecrets} placeholder="Value, for example application/json" />
            <details className="ci-details">
              <summary>Time limit and retries</summary>
              <div className="form-grid">
                <label className="field"><span>Time limit (seconds, up to 30)</span><input className="input" type="number" min={1} max={30} value={cfg.timeoutSeconds} onChange={(e) => set({ timeoutSeconds: Number(e.target.value) })} /></label>
                <label className="field"><span>Retries when busy or down (0 to 3)</span><input className="input" type="number" min={0} max={3} value={cfg.retry.attempts} onChange={(e) => set({ retry: { ...cfg.retry, attempts: Number(e.target.value) } })} /></label>
                <label className="field"><span>Wait between retries (seconds)</span><input className="input" type="number" min={1} max={10} value={cfg.retry.delaySeconds} onChange={(e) => set({ retry: { ...cfg.retry, delaySeconds: Number(e.target.value) } })} /></label>
              </div>
              <p className="muted small">Retries happen only when there is no answer, or the answer is 408, 429 or a 5xx error.</p>
            </details>
          </div>
        )}

        {step === 1 && (
          <div className="ci-api">
            <nav className="ci-api-list" aria-label="Saved requests">
              {cfg.requests.map((r) => (
                <button key={r.id} type="button" className="ci-api-item" aria-current={r.id === current ? 'true' : undefined} onClick={() => setCurrent(r.id)}>
                  <span className="ci-method">{r.method}</span>
                  <span className="ci-api-name">{r.name}<span className="muted small">{r.use === 'search' ? 'Search function' : 'Action'}</span></span>
                  {r.lastTest ? <Badge tone={r.lastTest.ok ? 'success' : 'danger'}>{r.lastTest.ok ? 'Tested' : `Failed${r.lastTest.status ? ` ${r.lastTest.status}` : ''}`}</Badge> : <Badge>Not tested</Badge>}
                </button>
              ))}
              <div className="row">
                <Button size="sm" icon="plus" onClick={() => { const r = newApiRequest(); set({ requests: [...cfg.requests, r] }); setCurrent(r.id); }}>Request</Button>
                <Button size="sm" icon="plus" onClick={() => { const r = newApiRequest('search'); set({ requests: [...cfg.requests, r] }); setCurrent(r.id); }}>Search function</Button>
              </div>
            </nav>
            {req ? (
              <RequestEditor key={req.id} r={req} set={setReq} baseUrl={cfg.baseUrl} save={save} integrationId={id}
                remove={() => { const rest = cfg.requests.filter((x) => x.id !== req.id); set({ requests: rest }); setCurrent(rest[0]?.id ?? null); }}
                duplicate={() => { const copy = { ...structuredClone(req), id: newApiRequest().id, name: `Copy of ${req.name}`.slice(0, 200), lastTest: null }; set({ requests: [...cfg.requests, copy] }); setCurrent(copy.id); }} />
            ) : <p className="muted">Add a request to start.</p>}
          </div>
        )}

        {step === 2 && (
          <div className="form">
            <p>{status === 'active' ? 'This connection is active. Saving keeps it running with the new settings.' : 'Activate so the saved requests can be used, or keep it as a draft.'}</p>
            <ul className="ci-summary">
              <li><span>Base address</span><strong className="ci-break">{cfg.baseUrl}{cfg.version.in === 'path' ? `/${cfg.version.value}` : ''}</strong></li>
              <li><span>Authentication</span><strong>{AUTH_LABEL[cfg.auth.type]}</strong></li>
              <li><span>Requests</span><strong>{cfg.requests.length === 0 ? 'None yet' : cfg.requests.map((r) => `${r.method} ${r.name}${r.lastTest?.ok ? '' : ' (not tested successfully)'}`).join(', ')}</strong></li>
              <li><span>Time limit</span><strong>{cfg.timeoutSeconds} seconds, {cfg.retry.attempts} {cfg.retry.attempts === 1 ? 'retry' : 'retries'}</strong></li>
            </ul>
            {cfg.requests.some((r) => !r.lastTest?.ok) && <Alert tone="warning">Some requests have not had a successful test. Test them on the Requests step before relying on them.</Alert>}
          </div>
        )}

        {error && <Alert>{error}</Alert>}
        <div className="form-actions ci-actions">
          {step > 0 && <Button onClick={() => setStep((s) => s - 1)} icon="chevronLeft">Back</Button>}
          <span className="topbar-spacer" />
          {step < STEPS.length - 1 && <Button variant="primary" loading={busy} onClick={next}>Save and continue</Button>}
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

// ---------------------------------------------------------------- one request

function RequestEditor({ r, set, baseUrl, save, integrationId, remove, duplicate }: {
  r: ApiRequest; set: (p: Partial<ApiRequest>) => void; baseUrl: string; save: () => Promise<string | null>; integrationId: string | null; remove: () => void; duplicate: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(r.inputs.map((i) => [i.name, i.example ?? ''])));
  const [result, setResult] = useState<ApiTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState('');
  const hasBody = r.method !== 'GET' && r.method !== 'DELETE';

  // Path parameters follow the {names} in the path; inputs used as {{input.x}} are added automatically.
  useEffect(() => {
    const names = pathParamNames(r.path);
    const have = r.pathParams.map((p) => p.name);
    if (names.join() !== have.join()) set({ pathParams: names.map((n) => r.pathParams.find((p) => p.name === n) ?? { name: n, value: '' }) });
    const used = inputNamesIn(r).filter((n) => !r.inputs.some((i) => i.name === n));
    if (used.length) set({ inputs: [...r.inputs, ...used.map((n) => ({ name: n, label: n, required: true }))] });
  }, [r.path, r.query, r.headers, r.body, r.pathParams]);

  const run = async () => {
    setTestError(''); setResult(null);
    const saved = await save();
    if (!saved) return;
    setTesting(true);
    try {
      const out = await api<ApiTestResult>('POST', `/integrations/${saved}/test`, { requestId: r.id, inputs: values });
      setResult(out);
      set({ lastTest: { ok: out.ok, status: out.status, at: new Date().toISOString() } });
    }
    catch (e) { setTestError((e as Error).message); }
    finally { setTesting(false); }
  };

  const preview = useMemo(() => {
    const qs = r.query.filter((q) => q.name).map((q) => `${encodeURIComponent(q.name)}=${q.value}`).join('&');
    return `${baseUrl.replace(/\/+$/, '')}${r.path.startsWith('/') || !r.path ? r.path : `/${r.path}`}${qs ? `?${qs}` : ''}`;
  }, [baseUrl, r.path, r.query]);

  return (
    <div className="form ci-api-editor">
      <div className="form-grid">
        <label className="field"><span>Name<span className="req">*</span></span><input className="input" value={r.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="field"><span>Saved as</span>
          <ColoredSelect className="input" value={r.use} onChange={(e) => set({ use: e.target.value as ApiRequest['use'] })}>
            <option value="action">API action</option><option value="search">Search function</option>
          </ColoredSelect>
        </label>
      </div>
      <label className="field"><span>Description</span><input className="input" value={r.description ?? ''} maxLength={1000} onChange={(e) => set({ description: e.target.value })} placeholder="Optional" /></label>
      <div className="ci-request-line">
        <ColoredSelect className="input" value={r.method} aria-label="HTTP method" onChange={(e) => { const m = e.target.value as ApiRequest['method']; set({ method: m, bodyType: m === 'GET' || m === 'DELETE' ? 'none' : r.bodyType === 'none' ? 'json' : r.bodyType }); }}>
          {METHODS.map((m) => <option key={m}>{m}</option>)}
        </ColoredSelect>
        <input className="input" value={r.path} aria-label="Endpoint path" onChange={(e) => set({ path: e.target.value })} placeholder="/contacts/search or /contacts/{id}" />
      </div>
      <p className="muted small ci-break">Sends to {preview}</p>

      <Rows title="Path parameters" hint="Write {name} in the path to add one." rows={r.pathParams} fixedNames onChange={(pathParams) => set({ pathParams })} />
      <Rows title="Query parameters" rows={r.query} onChange={(query) => set({ query })} add="Add query parameter" />
      <Rows title="Headers for this request" hint="Sent in addition to the connection's headers and authentication." rows={r.headers} onChange={(headers) => set({ headers })} add="Add header" />

      {hasBody && (
        <div className="stack-sm">
          <span className="ci-legend">Body</span>
          <div className="segmented" role="group" aria-label="Body type">
            {(['json', 'form', 'text', 'none'] as const).map((b) => <button key={b} type="button" aria-pressed={r.bodyType === b} onClick={() => set({ bodyType: b })}>{{ json: 'JSON', form: 'Form', text: 'Text', none: 'None' }[b]}</button>)}
          </div>
          {r.bodyType !== 'none' && (
            <textarea className="input ci-json" rows={8} value={r.body} onChange={(e) => set({ body: e.target.value })} spellCheck={false}
              placeholder={r.bodyType === 'text' ? 'Plain text, can use {{input.email}}' : '{\n  "email": "{{input.email}}",\n  "status": "active"\n}'} aria-label="Request body" />
          )}
          {r.bodyType === 'form' && <p className="muted small">Write the form fields as a JSON object; they are sent URL-encoded.</p>}
        </div>
      )}

      <Inputs r={r} set={set} />

      <details className="ci-details">
        <summary>Answer and pagination</summary>
        <div className="form-grid">
          <label className="field"><span>Expected answer</span>
            <ColoredSelect className="input" value={r.responseFormat} onChange={(e) => set({ responseFormat: e.target.value as ApiRequest['responseFormat'] })}><option value="auto">Detect</option><option value="json">JSON</option><option value="text">Text</option></ColoredSelect>
          </label>
          <label className="field"><span>Time limit for this request</span><input className="input" type="number" min={1} max={30} value={r.timeoutSeconds ?? ''} placeholder="Connection default" onChange={(e) => set({ timeoutSeconds: e.target.value ? Number(e.target.value) : null })} /></label>
          <label className="field"><span>Records are at</span><input className="input" value={r.listPath} onChange={(e) => set({ listPath: e.target.value })} placeholder="$.data (empty: the whole answer)" /></label>
          <label className="field"><span>Result</span>
            <ColoredSelect className="input" value={r.result} onChange={(e) => set({ result: e.target.value as ApiRequest['result'] })}><option value="single">One record</option><option value="list">Several records</option></ColoredSelect>
          </label>
        </div>
        <PaginationFields r={r} set={set} />
      </details>

      <div className="stack-sm ci-test-box">
        <span className="ci-legend">Test request</span>
        {r.inputs.length > 0 && (
          <div className="form-grid">
            {r.inputs.map((i) => (
              <label key={i.name} className="field"><span>{i.label || i.name}{i.required && <span className="req">*</span>}</span>
                <input className="input" value={values[i.name] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [i.name]: e.target.value }))} placeholder={i.example ?? `{{input.${i.name}}}`} />
              </label>
            ))}
          </div>
        )}
        <div className="toolbar">
          <Button variant="primary" icon="link" loading={testing} onClick={run} disabled={!integrationId && !baseUrl}>Test request</Button>
          <Button size="sm" onClick={duplicate}>Duplicate</Button>
          <Button size="sm" variant="danger" onClick={remove}>Remove request</Button>
        </div>
        <p className="muted small">Sends one real request with these values (saving first) and shows the real answer.</p>
        {testError && <Alert>{testError}</Alert>}
        {result && <ApiResult res={result} r={r} set={set} />}
      </div>
    </div>
  );
}

function Rows({ title, hint, rows, onChange, add, fixedNames }: { title: string; hint?: string; rows: NameValue[]; onChange: (r: NameValue[]) => void; add?: string; fixedNames?: boolean }) {
  if (fixedNames && rows.length === 0) return null;
  const upd = (i: number, p: Partial<NameValue>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="stack-sm">
      <span className="ci-legend">{title}</span>
      {hint && <span className="muted small">{hint}</span>}
      {rows.map((r, i) => (
        <div key={i} className="ci-kv-row">
          <input className="input" value={r.name} readOnly={fixedNames} onChange={(e) => upd(i, { name: e.target.value })} placeholder="Name" aria-label={`${title}: name`} />
          <input className="input" value={r.value} onChange={(e) => upd(i, { value: e.target.value })} placeholder="Value, can use {{input.email}}" aria-label={`${title}: value of ${r.name || 'row'}`} />
          {!fixedNames && <IconButton icon="trash" size="sm" label={`Remove ${r.name || 'row'}`} onClick={() => onChange(rows.filter((_, j) => j !== i))} />}
        </div>
      ))}
      {add && <div><Button size="sm" icon="plus" onClick={() => onChange([...rows, { name: '', value: '' }])}>{add}</Button></div>}
    </div>
  );
}

function Inputs({ r, set }: { r: ApiRequest; set: (p: Partial<ApiRequest>) => void }) {
  const upd = (i: number, p: Partial<ApiRequest['inputs'][number]>) => set({ inputs: r.inputs.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  return (
    <div className="stack-sm">
      <span className="ci-legend">Inputs</span>
      <span className="muted small">Values given when the request runs, used as {'{{input.name}}'}. Typing {'{{input.email}}'} above adds one.</span>
      {r.inputs.map((x, i) => (
        <div key={i} className="ci-input-row">
          <input className="input" value={x.name} onChange={(e) => upd(i, { name: e.target.value })} placeholder="email" aria-label="Input name" />
          <input className="input" value={x.label ?? ''} onChange={(e) => upd(i, { label: e.target.value })} placeholder="Label" aria-label={`Label of ${x.name}`} />
          <input className="input" value={x.example ?? ''} onChange={(e) => upd(i, { example: e.target.value })} placeholder="Example value" aria-label={`Example for ${x.name}`} />
          <label className="cf-check small"><input type="checkbox" checked={!!x.required} onChange={(e) => upd(i, { required: e.target.checked })} />Required</label>
          <IconButton icon="trash" size="sm" label={`Remove input ${x.name}`} onClick={() => set({ inputs: r.inputs.filter((_, j) => j !== i) })} />
        </div>
      ))}
      <div><Button size="sm" icon="plus" onClick={() => set({ inputs: [...r.inputs, { name: '', label: '', required: false }] })}>Add input</Button></div>
    </div>
  );
}

function PaginationFields({ r, set }: { r: ApiRequest; set: (p: Partial<ApiRequest>) => void }) {
  const p = r.pagination;
  const setP = (x: Partial<ApiRequest['pagination']>) => set({ pagination: { ...p, ...x } });
  return (
    <div className="form-grid">
      <label className="field"><span>Pagination</span>
        <ColoredSelect className="input" value={p.type} onChange={(e) => setP({ type: e.target.value as ApiRequest['pagination']['type'], ...(e.target.value === 'page' ? { param: 'page', size: 50, start: 1 } : e.target.value === 'offset' ? { param: 'offset', sizeParam: 'limit', size: 50 } : e.target.value === 'cursor' ? { param: 'cursor' } : {}) })}>
          <option value="none">None (one request)</option><option value="page">Page number</option><option value="offset">Offset and limit</option><option value="cursor">Cursor from the answer</option><option value="link">Next-page link</option>
        </ColoredSelect>
      </label>
      {(p.type === 'page' || p.type === 'offset' || p.type === 'cursor') && <label className="field"><span>{p.type === 'page' ? 'Page parameter' : p.type === 'offset' ? 'Offset parameter' : 'Cursor parameter'}</span><input className="input" value={p.param ?? ''} onChange={(e) => setP({ param: e.target.value })} /></label>}
      {(p.type === 'page' || p.type === 'offset') && (
        <>
          <label className="field"><span>Page size parameter</span><input className="input" value={p.sizeParam ?? ''} onChange={(e) => setP({ sizeParam: e.target.value })} placeholder="per_page or limit" /></label>
          <label className="field"><span>Records per page</span><input className="input" type="number" min={1} max={1000} value={p.size ?? 50} onChange={(e) => setP({ size: Number(e.target.value) })} /></label>
        </>
      )}
      {p.type === 'page' && <label className="field"><span>First page is</span><ColoredSelect className="input" value={p.start ?? 1} onChange={(e) => setP({ start: Number(e.target.value) })}><option value={1}>1</option><option value={0}>0</option></ColoredSelect></label>}
      {p.type === 'cursor' && <label className="field"><span>Next cursor is at</span><input className="input" value={p.cursorPath ?? ''} onChange={(e) => setP({ cursorPath: e.target.value })} placeholder="$.meta.next_cursor" /></label>}
      {p.type === 'link' && <label className="field"><span>Next page address is at</span><input className="input" value={p.nextPath ?? ''} onChange={(e) => setP({ nextPath: e.target.value })} placeholder="Empty: the Link header" /></label>}
      {p.type !== 'none' && <label className="field"><span>Fetch at most (pages)</span><input className="input" type="number" min={1} max={10} value={p.maxPages} onChange={(e) => setP({ maxPages: Number(e.target.value) })} /></label>}
    </div>
  );
}

/** The real answer of a test, its fields (pick the ones to keep), and the records read with the chosen fields. */
function ApiResult({ res, r, set }: { res: ApiTestResult; r: ApiRequest; set: (p: Partial<ApiRequest>) => void }) {
  const list = r.listPath.replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1');
  // A field path as seen from one record: "data.0.email" becomes "email" when records are at "data".
  const relative = (path: string) => {
    if (list && path.startsWith(`${list}.0.`)) return path.slice(list.length + 3);
    if (list && path.startsWith(`${list}.`)) return path.slice(list.length + 1);
    if (!list && /^0\./.test(path)) return path.slice(2);
    return path;
  };
  const lists = res.fields.filter((f) => f.type === 'list');
  const leaves = res.fields.filter((f) => f.type !== 'object' && f.type !== 'list' && (!list || path0(f.path, list)));
  const chosen = new Set(r.fields.map((f) => f.path));
  const addField = (path: string) => {
    const rel = relative(path);
    if (chosen.has(rel)) { set({ fields: r.fields.filter((f) => f.path !== rel) }); return; }
    let n = fieldNameFor(rel);
    while (r.fields.some((f) => f.name === n)) n = `${n}_2`;
    set({ fields: [...r.fields, { name: n, path: rel }] });
  };
  const shown = res.records.slice(0, 10);
  const cols = r.fields.length ? r.fields.map((f) => f.name) : [...new Set(shown.flatMap((x) => Object.keys(x)))].slice(0, 8);
  return (
    <div className="stack-sm" aria-live="polite">
      <Alert tone={res.ok ? 'success' : 'danger'}>
        {res.ok ? `Success: ${res.status} in ${res.durationMs} ms${res.pages > 1 ? ` over ${res.pages} pages` : ''}.` : `Failed${res.status ? ` (${res.status})` : ''}: ${res.error ?? 'no answer'}`}
        {!res.ok && res.hint && <span className="ci-block">{res.hint}</span>}
      </Alert>
      {res.attempts.length > 1 && <p className="muted small">Tried {res.attempts.length} times: {res.attempts.map((a) => a.status ?? a.error).join(', ')}.</p>}
      <HttpPanels request={res.request} response={res.response} status={res.status} durationMs={res.durationMs} />
      {res.fields.length > 0 && (
        <div className="stack-sm">
          <span className="ci-legend">Fields in the answer</span>
          {lists.length > 0 && (
            <div className="row">
              <span className="muted small">Records are at:</span>
              <Button size="sm" variant={!list ? 'primary' : undefined} onClick={() => set({ listPath: '' })}>Whole answer</Button>
              {lists.map((l) => <Button key={l.path} size="sm" variant={list === l.path ? 'primary' : undefined} onClick={() => set({ listPath: l.path, result: r.result })}>{l.path}</Button>)}
            </div>
          )}
          <table className="table ci-fields">
            <thead><tr><th>Path</th><th>Type</th><th>Example</th><th><span className="sr-only">Keep</span></th></tr></thead>
            <tbody>
              {leaves.slice(0, 60).map((f) => {
                const rel = relative(f.path);
                return (
                  <tr key={f.path}>
                    <td><code>{rel || '(value)'}</code></td><td>{f.type}</td><td className="ci-break">{f.sample === undefined ? '' : String(f.sample).slice(0, 80)}</td>
                    <td><Button size="sm" onClick={() => addField(f.path)}>{chosen.has(rel) ? 'Remove' : 'Keep'}</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {r.fields.length > 0 && (
        <div className="stack-sm">
          <span className="ci-legend">Kept fields (saved with the request)</span>
          {r.fields.map((f, i) => (
            <div key={f.path} className="ci-kv-row">
              <input className="input" value={f.name} aria-label={`Name for ${f.path}`} onChange={(e) => set({ fields: r.fields.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              <code className="ci-code">{f.path}</code>
              <IconButton icon="trash" size="sm" label={`Remove ${f.name}`} onClick={() => set({ fields: r.fields.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <p className="muted small">Test again after changing fields to see the records with them.</p>
        </div>
      )}
      {res.ok && (
        <div className="stack-sm">
          <span className="ci-legend">{res.records.length === 0 ? 'No records in the answer' : `Records read (${res.records.length}${res.morePages ? ', more pages not fetched' : ''})`}</span>
          {shown.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>{shown.map((x, i) => <tr key={i}>{cols.map((c) => <td key={c} className="ci-break">{fmt(x[c])}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const path0 = (path: string, list: string) => path === list || path.startsWith(`${list}.`);
const fmt = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v).slice(0, 120) : String(v).slice(0, 120));
