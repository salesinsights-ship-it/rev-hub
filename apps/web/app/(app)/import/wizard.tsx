'use client';
import { ColoredSelect } from '@/components/colored-select';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/client';
import { bySlug, OBJECTS, when } from '@/lib/objects';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, ButtonLink, Card, PageHeader } from '@/components/ui';

interface Preview { headers: string[]; sample: string[][]; fields: { name: string; label: string }[]; matchOn: string[]; suggest: Record<string, string> }
interface Status { id: string; status: string; fileName: string; rowsTotal: number; rowsCreated: number; rowsUpdated: number; rowsFailed: number; rowsDuplicate: number; errors: { rowNo: number; errors: string[]; kind?: 'failed' | 'duplicate' }[] }
interface Past { id: string; fileName: string; objectType: string; status: string; rowsTotal: number; rowsCreated: number; rowsUpdated: number; rowsFailed: number; rowsDuplicate?: number; createdAt: string }
interface DupCheck { checked: number; duplicates: number; existing: number; inFile: number; samples: { rowNo: number; reason: string }[] }
const SOURCES = ['Import', 'Scraped', 'Web form', 'Webinar', 'Referral', 'Event', 'Cold outreach', 'Partner', 'Other'];

// The largest file the server accepts. 25 MB on a server of our own; on Vercel each request is capped at 4.5 MB, so
// NEXT_PUBLIC_IMPORT_MAX_MB is set to 4 there (docs/vercel.md). Larger files have to be split.
const MAX_MB = Number(process.env.NEXT_PUBLIC_IMPORT_MAX_MB) || 25;
const MAX_BYTES = MAX_MB * 1024 * 1024;

/** Import a CSV file: pick the record type and file, match columns, run, and read the error report. */
export function ImportWizard() {
  const sp = useSearchParams();
  const [slug, setSlug] = useState(bySlug(sp.get('type') ?? '') ? sp.get('type')! : 'contacts');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<'create' | 'both' | 'update'>('create');
  const [matchOn, setMatchOn] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [past, setPast] = useState<Past[]>([]);
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const [starting, setStarting] = useState(false);
  const [source, setSource] = useState('Import');
  const [dups, setDups] = useState<DupCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const o = bySlug(slug)!;

  useEffect(() => { api<Past[]>('GET', '/imports').then(setPast).catch(() => {}); }, [status?.status]);
  useEffect(() => {
    if (!status || status.status === 'done' || status.status === 'failed') return;
    const h = setTimeout(() => api<Status>('GET', `/imports/${status.id}`).then(setStatus), 1000);
    return () => clearTimeout(h);
  }, [status]);

  async function choose(f: File | undefined) {
    setError(''); setPreview(null); setStatus(null);
    if (!f) return;
    const tooBig = `The file is larger than ${MAX_MB} MB. Split it into smaller files and import them one after another.`;
    if (f.size > MAX_BYTES) { setError(tooBig); return; }
    const text = await f.text();
    // The file travels inside a JSON request, which adds a little (quotes and line breaks are written twice).
    if (new Blob([JSON.stringify(text)]).size > MAX_BYTES) { setError(tooBig); return; }
    setFile({ name: f.name, text });
    try {
      const p = await api<Preview>('POST', '/imports/preview', { objectType: slug, csv: text.slice(0, 200_000) });
      setPreview(p); setMapping(p.suggest); setMatchOn(p.matchOn.find((m) => m !== 'id') ?? 'id');
    } catch (e) { setError((e as Error).message); }
  }

  async function start() {
    if (!file) return;
    setError(''); setStarting(true);
    try {
      const r = await api<{ id: string }>('POST', '/imports', { objectType: slug, fileName: file.name, csv: file.text, mapping, mode, matchOn: mode === 'create' ? undefined : matchOn, originalSource: source });
      setStatus(await api<Status>('GET', `/imports/${r.id}`));
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong'); } finally { setStarting(false); }
  }

  const running = status && (status.status === 'pending' || status.status === 'running');
  const step = status ? 3 : preview ? 2 : 1;
  const processed = status ? status.rowsCreated + status.rowsUpdated + status.rowsFailed + (status.rowsDuplicate ?? 0) : 0;
  const reset = () => { setStatus(null); setFile(null); setPreview(null); setDups(null); };
  async function checkDuplicates() {
    if (!file) return;
    setChecking(true); setError('');
    try { setDups(await api<DupCheck>('POST', '/quality/import-check', { objectType: slug, csv: file.text, mapping })); }
    catch (e) { setError((e as Error).message); } finally { setChecking(false); }
  }
  return (
    <>
      <PageHeader title="Import" description="Bring records in from a CSV file (save Excel or Google Sheets as CSV). Linked records can be given by name: the school branch as “School, Branch”, the owner as their email, and the pipeline and stage by name." />
      <ol className="steps" aria-label="Import steps">
        {['Choose file', 'Match columns', 'Import'].map((label, i) => <li key={label} className={step === i + 1 ? 'on' : step > i + 1 ? 'done' : undefined} aria-current={step === i + 1 ? 'step' : undefined}><span>{step > i + 1 ? <Icon name="check" size={12} /> : i + 1}</span>{label}</li>)}
      </ol>

      {!status && (
        <Card>
          <div className="form">
            <label className="field w-select"><span>What are you importing?</span>
              <ColoredSelect className="input" value={slug} onChange={(e) => { setSlug(e.target.value); setFile(null); setPreview(null); setStatus(null); }}>
                {OBJECTS.map((x) => <option key={x.slug} value={x.slug}>{x.plural}</option>)}
              </ColoredSelect>
            </label>
            <label className={`dropzone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
              onDrop={(e) => { e.preventDefault(); setOver(false); choose(e.dataTransfer.files?.[0]); }}>
              <Icon name="upload" size={22} />
              {file ? <><strong>{file.name}</strong><span>{(file.text.split('\n').length - 1).toLocaleString('en-IN')} rows (about). Choose another file to replace it.</span></>
                : <><strong>Drop a CSV file here, or click to choose</strong><span>Up to {MAX_MB} MB and 100,000 rows</span></>}
              <input key={slug} className="sr-only" type="file" accept=".csv,text/csv" onChange={(e) => choose(e.target.files?.[0])} />
            </label>
            {error && <Alert>{error}</Alert>}
          </div>
        </Card>
      )}

      {preview && file && !status && (
        <Card flush title={`Match columns to ${o.singular.toLowerCase()} fields`} label="Match columns">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Column in your file</th><th>Example</th><th>Goes into</th></tr></thead>
              <tbody>
                {preview.headers.map((h, i) => (
                  <tr key={h + i}>
                    <td><strong>{h}</strong></td>
                    <td className="muted">{preview.sample.map((r) => r[i]).filter(Boolean).slice(0, 2).join(' · ')}</td>
                    <td>
                      <ColoredSelect className="input compact" aria-label={`Field for ${h}`} value={mapping[h] ?? ''} onChange={(e) => setMapping((m) => ({ ...m, [h]: e.target.value }))}>
                        <option value="">Don’t import</option>
                        {preview.fields.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
                      </ColoredSelect>
                      {mapping[h] ? null : <span className="muted small"> skipped</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pad form">
            <div className="toolbar">
              <label className="field"><span>Existing records</span>
                <ColoredSelect className="input" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                  <option value="create">Only create new records</option>
                  <option value="both">Create new and update matches</option>
                  <option value="update">Only update matches</option>
                </ColoredSelect>
              </label>
              {mode !== 'create' && (
                <label className="field"><span>Match on</span>
                  <ColoredSelect className="input" value={matchOn} onChange={(e) => setMatchOn(e.target.value)}>
                    {preview.matchOn.map((m) => <option key={m} value={m}>{preview.fields.find((f) => f.name === m)?.label ?? m}</option>)}
                  </ColoredSelect>
                </label>
              )}
            </div>
            <label className="field w-select"><span>Where did this data come from?</span>
              <ColoredSelect className="input" value={source} onChange={(e) => setSource(e.target.value)}>
                {SOURCES.map((x) => <option key={x} value={x}>{x === 'Scraped' ? 'Scraped (web or data provider)' : x}</option>)}
              </ColoredSelect>
            </label>
            <p className="muted small">New records get this as their Original source and the file name as its detail, unless your file has those columns. It never changes afterwards.</p>
            {slug === 'contacts' && (
              <div className="dup-check">
                <Button size="sm" icon="search" loading={checking} onClick={checkDuplicates}>Check for duplicates first</Button>
                {dups && (dups.duplicates === 0
                  ? <span className="small"><Badge tone="success">No duplicates</Badge> in {dups.checked.toLocaleString('en-IN')} rows</span>
                  : <span className="small"><Badge tone="warning">{dups.duplicates.toLocaleString('en-IN')} duplicate{dups.duplicates === 1 ? '' : 's'}</Badge> {dups.existing.toLocaleString('en-IN')} already in the CRM, {dups.inFile.toLocaleString('en-IN')} repeated in the file. They will be skipped and listed, not imported.</span>)}
              </div>
            )}
            {dups && dups.samples.length > 0 && <ul className="dup-samples small">{dups.samples.slice(0, 5).map((x) => <li key={x.rowNo}>Row {x.rowNo}: {x.reason}</li>)}</ul>}
            {error && <Alert>{error}</Alert>}
            <div className="form-actions">
              <Button variant="primary" icon="upload" loading={starting} onClick={start} disabled={!Object.values(mapping).some(Boolean)}>Import {Object.values(mapping).filter(Boolean).length} columns</Button>
              <Button variant="ghost" onClick={reset}>Start over</Button>
            </div>
          </div>
        </Card>
      )}

      {status && (
        <Card title={<>{running ? 'Importing…' : status.status === 'done' ? 'Import finished' : 'Import stopped'} <span className="muted small">{status.fileName}</span></>} label="Import result">
          <div className="stack" aria-live="polite">
            {running && <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={status.rowsTotal || 1} aria-valuenow={processed}><span style={{ width: `${status.rowsTotal ? Math.round((processed / status.rowsTotal) * 100) : 5}%` }} /></div>}
            <div className="stats">
              <span><strong>{status.rowsTotal.toLocaleString('en-IN')}</strong>rows in file</span>
              <span><strong>{status.rowsCreated.toLocaleString('en-IN')}</strong>created</span>
              <span><strong>{status.rowsUpdated.toLocaleString('en-IN')}</strong>updated</span>
              <span><strong className={status.rowsDuplicate ? 'warn-text' : undefined}>{(status.rowsDuplicate ?? 0).toLocaleString('en-IN')}</strong>duplicates skipped</span>
              <span><strong className={status.rowsFailed ? 'error' : undefined}>{status.rowsFailed.toLocaleString('en-IN')}</strong>failed</span>
            </div>
            {status.errors.length > 0 && (
              <>
                <div className="table-wrap"><table><thead><tr><th>Row</th><th>Status</th><th>Problem</th></tr></thead><tbody>
                  {status.errors.slice(0, 20).map((e) => <tr key={e.rowNo}><td>{e.rowNo}</td><td><Badge tone={e.kind === 'duplicate' ? 'warning' : 'danger'}>{e.kind === 'duplicate' ? 'Duplicate' : 'Failed'}</Badge></td><td className="wrap">{e.errors.join('; ')}</td></tr>)}
                </tbody></table></div>
                <div><ButtonLink href={`/api/imports/${status.id}/errors.csv`} icon="download" download>Download the error report</ButtonLink></div>
              </>
            )}
            {!running && <div className="form-actions"><ButtonLink variant="primary" href={`/records/${slug}`}>Open {o.plural.toLowerCase()}</ButtonLink><Button onClick={reset}>Import another file</Button></div>}
          </div>
        </Card>
      )}

      {past.length > 0 && (
        <Card flush title="Your recent imports">
          <div className="table-wrap"><table><thead><tr><th>File</th><th>Type</th><th>Status</th><th className="num">Created</th><th className="num">Updated</th><th className="num">Duplicates</th><th className="num">Failed</th><th>When</th></tr></thead><tbody>
            {past.map((p) => (
              <tr key={p.id}><td><strong>{p.fileName}</strong></td><td>{OBJECTS.find((x) => x.key === p.objectType)?.plural}</td>
                <td><Badge tone={p.status === 'done' ? 'success' : p.status === 'failed' ? 'danger' : 'info'}>{p.status === 'done' ? 'Successful' : p.status === 'failed' ? 'Failed' : p.status === 'pending' ? 'Pending' : 'Running'}</Badge></td>
                <td className="num">{p.rowsCreated.toLocaleString('en-IN')}</td><td className="num">{p.rowsUpdated.toLocaleString('en-IN')}</td>
                <td className="num">{(p.rowsDuplicate ?? 0).toLocaleString('en-IN')}</td>
                <td className="num">{p.rowsFailed ? <a href={`/api/imports/${p.id}/errors.csv`} download>{p.rowsFailed.toLocaleString('en-IN')}</a> : 0}</td><td className="muted">{when(p.createdAt, true)}</td></tr>
            ))}
          </tbody></table></div>
        </Card>
      )}
    </>
  );
}
