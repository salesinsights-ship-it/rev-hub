'use client';
// "Receive a webhook" wizard: 1 Setup, 2 Listen, 3 Map, 4 Rules, 5 Activate. The first save creates a draft with its
// own address and secret; while it is a draft, requests sent to the address are only recorded, so the fields of a
// real request can be mapped and tried before anything is written to the CRM.
import { ColoredSelect } from '@/components/colored-select';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, Card, IconButton, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { api } from '@/lib/client';
import {
  DEFAULT_INBOUND, IN_CONTENT_LABEL, ON_MATCH_LABEL, TRANSFORM_LABEL, hookUrl, suggestInbound,
  type FieldMap, type InboundConfig, type Integration, type LastRequest, type OnMatch, type TargetField, type Transform, type TryResult,
} from '@/lib/integrations';
import '@/components/integrations.css';

const STEPS = ['Setup', 'Listen', 'Map', 'Rules', 'Activate'];
interface User { id: string; name: string; email: string; status: string }

export function ReceiveWizard({ id: initialId }: { id?: string }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [id, setId] = useState(initialId ?? null);
  const [step, setStep] = useState(0);
  const [loaded, setLoaded] = useState(!initialId);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [cfg, setCfg] = useState<InboundConfig>(DEFAULT_INBOUND);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [hint, setHint] = useState<string | undefined>();
  const [secret, setSecret] = useState<string | null>(null);
  const [status, setStatus] = useState<Integration['status']>('draft');
  const [targets, setTargets] = useState<TargetField[] | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [encryption, setEncryption] = useState(true);
  const [last, setLast] = useState<LastRequest | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<TargetField[]>('GET', '/integrations/inbound/fields').then(setTargets).catch((e) => setError(e.message));
    api<User[]>('GET', '/users').then((u) => setUsers(u.filter((x) => x.status !== 'deactivated'))).catch(() => {});
    api<{ encryption: boolean }>('GET', '/integrations/setup').then((s) => setEncryption(s.encryption)).catch(() => {});
    if (!initialId) return;
    api<Integration>('GET', `/integrations/${initialId}`).then((x) => {
      setName(x.name); setDescription(x.description ?? ''); setCfg({ ...DEFAULT_INBOUND, contentType: 'any', ...(x.config as unknown as Partial<InboundConfig>) });
      setPublicKey(x.publicKey ?? null); setHint(x.secretHints.signingSecret); setStatus(x.status); setLoaded(true);
    }).catch((e) => setError(e.message));
  }, [initialId]);

  const fetchLast = useCallback(async (integrationId: string) => {
    try {
      // Nothing received yet comes back as an empty answer.
      const r = await api<LastRequest | null>('GET', `/integrations/${integrationId}/last-request`);
      const v = r && Array.isArray(r.fields) ? r : null;
      setLast(v); return v;
    } catch { return null; }
  }, []);
  useEffect(() => { if (id) fetchLast(id); }, [id, fetchLast]);

  // While on the Listen step, check for a new request every few seconds.
  useEffect(() => {
    if (step !== 1 || !id) return;
    const t = setInterval(() => { fetchLast(id); }, 3000);
    return () => clearInterval(t);
  }, [step, id, fetchLast]);

  const save = async (): Promise<string | null> => {
    setError(''); setBusy(true);
    try {
      if (!id) {
        const r = await api<{ id: string; signingSecret: string }>('POST', '/integrations', { kind: 'webhook_in', name, description: description || null, config: cfg });
        const x = await api<Integration>('GET', `/integrations/${r.id}`);
        setId(r.id); setSecret(r.signingSecret); setPublicKey(x.publicKey ?? null); setHint(x.secretHints.signingSecret);
        window.history.replaceState(null, '', `/settings/integrations/${r.id}/edit`);
        return r.id;
      }
      await api('PATCH', `/integrations/${id}`, { name, description: description || null, config: cfg });
      return id;
    } catch (e) { setError((e as Error).message); return null; }
    finally { setBusy(false); }
  };

  const next = async () => {
    if (step === 0 && !name.trim()) { setError('Give the integration a name'); return; }
    if (step === 1 && cfg.mappings.length === 0 && last && targets) {
      const recordPath = guessRecordPath(last);
      setCfg((c) => ({ ...c, recordPath, eventIdPath: c.eventIdPath || guessEventId(last), mappings: suggestInbound(last.fields, recordPath, targets) }));
      setStep(2);
      return;
    }
    if (await save()) setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const finish = async (activate: boolean) => {
    const saved = await save();
    if (!saved) return;
    try {
      if (activate) await api('POST', `/integrations/${saved}/status`, { status: 'active' });
      toast(activate ? 'Active. Each request to the address now creates or updates a contact.' : 'Saved as a draft.');
      router.push(`/settings/integrations/${saved}`);
    } catch (e) { setError((e as Error).message); }
  };

  if (!loaded || !targets) return <Card><div className="stack-sm">{error ? <Alert>{error}</Alert> : Array.from({ length: 5 }, (_, i) => <Skeleton key={i} height={36} />)}</div></Card>;
  const set = (p: Partial<InboundConfig>) => setCfg((c) => ({ ...c, ...p }));

  return (
    <>
      <PageHeader back={{ href: '/settings/integrations', label: 'Custom integrations' }} title={initialId ? `Edit “${name}”` : 'Receive a webhook'}
        description="Let another system (a website form, an event tool, an LMS) create or update contacts here by sending requests to a private address." />
      <ol className="steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? 'on' : i < step ? 'done' : undefined}>
            <button type="button" className="ci-step-btn" onClick={() => (i < step || id) && setStep(i)} disabled={i > step && !id} aria-current={i === step ? 'step' : undefined}>
              <span>{i < step ? <Icon name="check" size={12} /> : i + 1}</span>{s}
            </button>
          </li>
        ))}
      </ol>
      {!encryption && <Alert tone="warning">The server has no encryption key yet, so the secret for checking requests cannot be stored. An admin adds INTEGRATIONS_ENCRYPTION_KEY in Vercel (see docs/integrations.md).</Alert>}
      {secret && (
        <Alert tone="info">
          <span className="stack-sm"><span>Secret, shown only now. Copy it into the other system: {cfg.verification === 'hmac' ? 'it signs each request with it' : `it sends it in the ${cfg.headerName} header`}.</span><code className="ci-code">{secret}</code></span>
        </Alert>
      )}

      <Card>
        {step === 0 && (
          <div className="form">
            <div className="form-grid">
              <label className="field"><span>Integration name<span className="req">*</span></span><input className="input" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Website enquiry form" autoFocus /></label>
              <label className="field"><span>Description</span><input className="input" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" /></label>
            </div>
            <div className="form-grid">
              <label className="field"><span>Expected HTTP method</span>
                <ColoredSelect className="input" value={cfg.method} onChange={(e) => set({ method: e.target.value as InboundConfig['method'] })}><option>POST</option><option>PUT</option><option>PATCH</option></ColoredSelect>
                <span className="hint">Requests with any other method are refused (405).</span>
              </label>
              <label className="field"><span>Expected content type</span>
                <ColoredSelect className="input" value={cfg.contentType} onChange={(e) => set({ contentType: e.target.value as InboundConfig['contentType'] })}>
                  {(Object.keys(IN_CONTENT_LABEL) as InboundConfig['contentType'][]).map((k) => <option key={k} value={k}>{IN_CONTENT_LABEL[k]}</option>)}
                </ColoredSelect>
                <span className="hint">Other types are refused (415). Up to 1 MB.</span>
              </label>
            </div>
            <fieldset className="cf-fieldset">
              <legend className="ci-legend">How the CRM checks each request comes from your system</legend>
              <label className="cf-check"><input type="radio" name="verify" checked={cfg.verification === 'hmac'} onChange={() => set({ verification: 'hmac' })} />
                <span><strong>Signature (recommended)</strong>. The sender signs each request with the secret (X-CRM-Signature header). Requests older than 5 minutes are refused.</span></label>
              <label className="cf-check"><input type="radio" name="verify" checked={cfg.verification === 'header_key'} onChange={() => set({ verification: 'header_key' })} />
                <span><strong>Secret key in a header</strong>. For tools that cannot sign (Zapier, Make, Google Apps Script): they send the secret in a header.</span></label>
              {cfg.verification === 'header_key' && (
                <label className="field"><span>Header name</span><input className="input" value={cfg.headerName} onChange={(e) => set({ headerName: e.target.value })} placeholder="X-Webhook-Key" /><span className="hint">Authorization also works, with the value “Bearer &lt;secret&gt;”.</span></label>
              )}
              <p className="muted small">Requests with no signature or key are always refused, so knowing the address alone is not enough.</p>
            </fieldset>
          </div>
        )}

        {step === 1 && publicKey && (
          <div className="form">
            <AddressBox publicKey={publicKey} method={cfg.method} />
            <p>Send one real request to this address from the other system. While this integration is a draft, requests are only recorded: nothing is added to the CRM. This page checks for it every few seconds.</p>
            <SenderHelp cfg={cfg} url={hookUrl(publicKey)} hint={hint} />
            {last ? (
              <div className="stack-sm">
                <Alert tone="success">Request received {new Date(last.receivedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium' })}. It has {last.fields.length} fields.</Alert>
                <pre className="ci-pre">{JSON.stringify(last.body, null, 2)}</pre>
              </div>
            ) : (
              <p className="row muted"><span className="spinner" aria-hidden /> Waiting for the first request…</p>
            )}
          </div>
        )}

        {step === 2 && <MapStep cfg={cfg} set={set} last={last} targets={targets} id={id!} save={save} />}

        {step === 3 && (
          <div className="form">
            <fieldset className="cf-fieldset">
              <legend className="ci-legend">If a contact with the same email (or, without an email, the same phone) already exists</legend>
              {(Object.keys(ON_MATCH_LABEL) as OnMatch[]).map((k) => (
                <label key={k} className="cf-check"><input type="radio" name="onMatch" checked={cfg.onMatch === k} onChange={() => set({ onMatch: k })} /><span>{ON_MATCH_LABEL[k]}{k === 'fill' && ' (recommended)'}</span></label>
              ))}
              <p className="muted small">If several contacts match, nothing is changed and the request is marked failed, so you can merge them and replay it. Where a contact first came from is never changed.</p>
            </fieldset>
            <label className="field"><span>Owner of new contacts</span>
              <ColoredSelect className="input w-select" value={cfg.ownerId ?? ''} onChange={(e) => set({ ownerId: e.target.value || null })}>
                <option value="">The admin who last saved this integration</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </ColoredSelect>
            </label>
          </div>
        )}

        {step === 4 && (
          <div className="form">
            <p>{status === 'active' ? 'This integration is active. Saving keeps it running with the new settings.' : 'Activate to start creating and updating contacts from each request, or keep it as a draft.'}</p>
            <ul className="ci-summary">
              <li><span>Address</span><strong className="ci-break">{publicKey ? hookUrl(publicKey) : '-'}</strong></li>
              <li><span>Accepts</span><strong>{cfg.method} · {IN_CONTENT_LABEL[cfg.contentType]}</strong></li>
              <li><span>Checked by</span><strong>{cfg.verification === 'hmac' ? 'Signature (X-CRM-Signature), within 5 minutes' : `Secret key in ${cfg.headerName}`}</strong></li>
              <li><span>Creates</span><strong>Contacts · {cfg.mappings.length} fields mapped</strong></li>
              <li><span>Existing contact</span><strong>{ON_MATCH_LABEL[cfg.onMatch]}</strong></li>
              <li><span>Owner</span><strong>{users.find((u) => u.id === cfg.ownerId)?.name ?? 'The admin who last saved it'}</strong></li>
              <li><span>Repeats</span><strong>The same event sent twice is processed once{cfg.eventIdPath ? ` (by ${cfg.eventIdPath})` : ''}</strong></li>
            </ul>
          </div>
        )}

        {error && <Alert>{error}</Alert>}
        <div className="form-actions ci-actions">
          {step > 0 && <Button onClick={() => setStep((s) => s - 1)} icon="chevronLeft">Back</Button>}
          <span className="topbar-spacer" />
          {step === 1 && !last && <Button onClick={() => setStep(2)}>Map without a request</Button>}
          {step < STEPS.length - 1 && <Button variant="primary" loading={busy} disabled={step === 1 && !last} onClick={next}>{step === 0 ? 'Save and get the address' : 'Save and continue'}</Button>}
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

/** Where the contact sits: "data" when the request is {data: {...}} and the top level has no email. */
function guessRecordPath(last: LastRequest): string {
  const top = last.fields.filter((f) => !f.path.includes('.'));
  if (top.some((f) => /mail|name|phone/i.test(f.path) && f.type !== 'object')) return '';
  const obj = top.find((f) => f.type === 'object' && last.fields.some((x) => x.path.startsWith(`${f.path}.`) && /mail|name|phone/i.test(x.path)));
  return obj?.path ?? '';
}
const guessEventId = (last: LastRequest) => last.fields.find((f) => /^(id|event_?id|eventId|submission_?id)$/i.test(f.path) && f.type !== 'object')?.path ?? '';

export function AddressBox({ publicKey, method = 'POST' }: { publicKey: string; method?: string }) {
  const { toast } = useFeedback();
  const url = hookUrl(publicKey);
  return (
    <div className="field">
      <span>Address for the other system ({method})</span>
      <span className="row"><code className="ci-code ci-grow">{url}</code><Button size="sm" onClick={async () => { await navigator.clipboard.writeText(url); toast('Address copied.'); }}>Copy</Button></span>
    </div>
  );
}

function SenderHelp({ cfg, url, hint }: { cfg: InboundConfig; url: string; hint?: string }) {
  const node = cfg.verification === 'hmac'
    ? `// Node.js: sign and send (SECRET is the secret shown when this integration was made${hint ? `, ${hint}` : ''})
const body = JSON.stringify({ id: 'evt_123', email: 'asha@example.com', name: 'Asha Rao' });
const t = Math.floor(Date.now() / 1000);
const v1 = require('crypto').createHmac('sha256', SECRET).update(\`\${t}.\${body}\`).digest('hex');
await fetch('${url}', { method: '${cfg.method}', body,
  headers: { 'content-type': 'application/json', 'x-crm-signature': \`t=\${t},v1=\${v1}\` } });`
    : `curl -X ${cfg.method} '${url}' \\
  -H 'content-type: application/json' \\
  -H '${cfg.headerName}: <SECRET>' \\
  -d '{"id":"evt_123","email":"asha@example.com","name":"Asha Rao"}'`;
  return (
    <details className="ci-details">
      <summary>How the other system sends it</summary>
      <p className="muted small">{IN_CONTENT_LABEL[cfg.contentType]}, up to 1 MB.{cfg.contentType === 'form' ? ' (The example sends JSON; send the same fields as form fields.)' : ''} The CRM answers 202 at once and saves the contact a moment later; a repeat of the same event (same id field, Idempotency-Key or X-Event-Id header, or identical body) is not processed twice.</p>
      <pre className="ci-pre">{node}</pre>
    </details>
  );
}

function MapStep({ cfg, set, last, targets, id, save }: { cfg: InboundConfig; set: (p: Partial<InboundConfig>) => void; last: LastRequest | null; targets: TargetField[]; id: string; save: () => Promise<string | null> }) {
  const [tryR, setTryR] = useState<TryResult | null>(null);
  const [terr, setTerr] = useState('');
  const [trying, setTrying] = useState(false);
  const fields = last?.fields ?? [];
  const objects = fields.filter((f) => f.type === 'object');
  const prefix = cfg.recordPath ? `${cfg.recordPath}.` : '';
  const sources = useMemo(() => fields.filter((f) => f.path.startsWith(prefix) && f.type !== 'object').map((f) => ({ ...f, rel: f.path.slice(prefix.length) })), [fields, prefix]);
  const label = (n: string) => targets.find((t) => t.name === n)?.label ?? n;
  const rows = cfg.mappings;
  const upd = (i: number, p: Partial<FieldMap>) => set({ mappings: rows.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  const free = targets.filter((t) => !rows.some((r) => r.target === t.name));
  const tryIt = async () => {
    setTerr(''); setTryR(null); setTrying(true);
    try { if (await save()) setTryR(await api<TryResult>('POST', `/integrations/${id}/test`, {})); } catch (e) { setTerr((e as Error).message); } finally { setTrying(false); }
  };
  return (
    <div className="form">
      <div className="form-grid">
        <label className="field"><span>The contact's details are in</span>
          <ColoredSelect className="input" value={cfg.recordPath} onChange={(e) => set({ recordPath: e.target.value })}>
            <option value="">The top level of the request</option>
            {objects.map((o) => <option key={o.path} value={o.path}>{o.path}</option>)}
            {cfg.recordPath && !objects.some((o) => o.path === cfg.recordPath) && <option value={cfg.recordPath}>{cfg.recordPath}</option>}
          </ColoredSelect>
        </label>
        <label className="field"><span>Unique event ID (optional)</span>
          <ColoredSelect className="input" value={cfg.eventIdPath} onChange={(e) => set({ eventIdPath: e.target.value })}>
            <option value="">None: use headers or the whole body</option>
            {fields.filter((f) => f.type === 'text' || f.type === 'number').map((f) => <option key={f.path} value={f.path}>{f.path}</option>)}
            {cfg.eventIdPath && !fields.some((f) => f.path === cfg.eventIdPath) && <option value={cfg.eventIdPath}>{cfg.eventIdPath}</option>}
          </ColoredSelect>
          <span className="hint">Used to skip the same event if it is sent again.</span>
        </label>
      </div>
      {!last && <Alert tone="info">No request has arrived yet, so type the field names the other system sends (dots for nested fields, for example contact.email).</Alert>}
      <div className="ci-map ci-map-in">
        <div className="ci-map-head" aria-hidden><span>Contact field</span><span>Comes from</span><span>Change</span><span /></div>
        {rows.map((r, i) => (
          <div key={i} className="ci-map-row">
            <ColoredSelect className="input" value={r.target} onChange={(e) => upd(i, { target: e.target.value })} aria-label="Contact field">
              <option value={r.target}>{label(r.target)}</option>
              {free.map((t) => <option key={t.name} value={t.name}>{t.label}</option>)}
            </ColoredSelect>
            <div className="ci-map-value">
              <ColoredSelect className="input" value={r.source !== undefined ? 'field' : 'fixed'} onChange={(e) => upd(i, e.target.value === 'field' ? { source: sources[0]?.rel ?? '', value: undefined } : { source: undefined, value: '' })} aria-label="Value type">
                <option value="field">Request field</option><option value="fixed">Fixed value</option>
              </ColoredSelect>
              {r.source !== undefined
                ? (sources.length
                  ? <ColoredSelect className="input" value={r.source} onChange={(e) => upd(i, { source: e.target.value })} aria-label="Request field">
                      {!sources.some((s) => s.rel === r.source) && <option value={r.source}>{r.source || 'Choose a field'}</option>}
                      {sources.map((s) => <option key={s.rel} value={s.rel}>{s.rel}{s.sample !== undefined && s.sample !== null ? ` (${String(s.sample).slice(0, 30)})` : ''}</option>)}
                    </ColoredSelect>
                  : <input className="input" value={r.source} onChange={(e) => upd(i, { source: e.target.value })} placeholder="email" aria-label="Request field" />)
                : (targets.find((t) => t.name === r.target)?.values
                  ? <ColoredSelect className="input" value={r.value ?? ''} onChange={(e) => upd(i, { value: e.target.value })} aria-label="Fixed value">
                      <option value="">Choose</option>
                      {targets.find((t) => t.name === r.target)!.values!.map((v) => <option key={v}>{v}</option>)}
                    </ColoredSelect>
                  : <input className="input" value={r.value ?? ''} onChange={(e) => upd(i, { value: e.target.value })} placeholder="Value" aria-label="Fixed value" />)}
            </div>
            <ColoredSelect className="input" value={r.transform ?? 'none'} onChange={(e) => upd(i, { transform: e.target.value as Transform })} aria-label="Change" disabled={r.source === undefined}>
              {(Object.keys(TRANSFORM_LABEL) as Transform[]).map((k) => <option key={k} value={k}>{TRANSFORM_LABEL[k]}</option>)}
            </ColoredSelect>
            <IconButton icon="trash" size="sm" label={`Remove ${label(r.target)}`} onClick={() => set({ mappings: rows.filter((_, j) => j !== i) })} />
          </div>
        ))}
      </div>
      <div className="toolbar">
        <Button size="sm" icon="plus" disabled={free.length === 0} onClick={() => set({ mappings: [...rows, { target: free[0].name, source: sources[0]?.rel ?? '', transform: 'none' }] })}>Add field</Button>
        {last && <Button size="sm" onClick={() => set({ mappings: suggestInbound(fields, cfg.recordPath, targets) })}>Suggest mapping again</Button>}
        <span className="topbar-spacer" />
        <Button size="sm" icon="eye" loading={trying} disabled={!last} onClick={tryIt}>Try with the last request</Button>
      </div>
      {terr && <Alert>{terr}</Alert>}
      {tryR && <TryResultView r={tryR} label={label} />}
    </div>
  );
}

export function TryResultView({ r, label }: { r: TryResult; label: (n: string) => string }) {
  const what = r.action === 'fail' ? `It would fail: ${r.problem}`
    : r.action === 'create' ? 'It would create a new contact.'
      : r.action === 'skip' ? `It matches “${r.match!.title}” by ${r.match!.by} and would leave it unchanged.`
        : `It matches “${r.match!.title}” by ${r.match!.by} and would ${r.action === 'fill' ? 'fill in its empty fields' : 'update it'}.`;
  return (
    <div className="stack-sm" aria-live="polite">
      <Alert tone={r.action === 'fail' ? 'danger' : 'success'}>{what} Nothing was saved.</Alert>
      {!r.recordFound && <Badge tone="warning">The contact's details were not found where you said they are</Badge>}
      <ul className="ci-summary">
        {Object.entries(r.input).map(([k, v]) => <li key={k}><span>{label(k)}</span><strong>{Array.isArray(v) ? v.join(', ') : String(v)}</strong></li>)}
        {Object.keys(r.input).length === 0 && <li><span>Fields</span><strong>None of the mapped fields had a value</strong></li>}
      </ul>
    </div>
  );
}
