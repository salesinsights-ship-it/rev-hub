'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/client';
import { bySlug, OBJECTS, when } from '@/lib/objects';

interface Preview { headers: string[]; sample: string[][]; fields: { name: string; label: string }[]; matchOn: string[]; suggest: Record<string, string> }
interface Status { id: string; status: string; fileName: string; rowsTotal: number; rowsCreated: number; rowsUpdated: number; rowsFailed: number; errors: { rowNo: number; errors: string[] }[] }
interface Past { id: string; fileName: string; objectType: string; status: string; rowsTotal: number; rowsCreated: number; rowsUpdated: number; rowsFailed: number; createdAt: string }

const MAX_BYTES = 25 * 1024 * 1024;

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
    if (f.size > MAX_BYTES) { setError('The file is larger than 25 MB. Split it into smaller files.'); return; }
    const text = await f.text();
    setFile({ name: f.name, text });
    try {
      const p = await api<Preview>('POST', '/imports/preview', { objectType: slug, csv: text.slice(0, 200_000) });
      setPreview(p); setMapping(p.suggest); setMatchOn(p.matchOn.find((m) => m !== 'id') ?? 'id');
    } catch (e) { setError((e as Error).message); }
  }

  async function start() {
    if (!file) return;
    setError('');
    try {
      const r = await api<{ id: string }>('POST', '/imports', { objectType: slug, fileName: file.name, csv: file.text, mapping, mode, matchOn: mode === 'create' ? undefined : matchOn });
      setStatus(await api<Status>('GET', `/imports/${r.id}`));
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong'); }
  }

  const running = status && (status.status === 'pending' || status.status === 'running');
  return (
    <>
      <h1>Import</h1>
      <p className="muted" style={{ margin: 0 }}>Upload a CSV file (save Excel or Google Sheets as CSV). Linked records can be given by name, for example the school branch as “School, Branch”, the owner as their email, and the pipeline and stage by name.</p>
      <section className="card form">
        <div className="toolbar">
          <label className="field" style={{ minWidth: 220 }}><span>What are you importing?</span>
            <select className="input" value={slug} onChange={(e) => { setSlug(e.target.value); setFile(null); setPreview(null); setStatus(null); }}>
              {OBJECTS.map((x) => <option key={x.slug} value={x.slug}>{x.plural}</option>)}
            </select>
          </label>
          <label className="field"><span>CSV file</span><input key={slug} className="input" type="file" accept=".csv,text/csv" onChange={(e) => choose(e.target.files?.[0])} /></label>
        </div>
        {error && <p role="alert" className="error">{error}</p>}
      </section>

      {preview && file && !status && (
        <section className="card form" aria-label="Match columns">
          <h2>Match columns to {o.singular.toLowerCase()} fields</h2>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead><tr><th>Column in your file</th><th>Example</th><th>Goes into</th></tr></thead>
              <tbody>
                {preview.headers.map((h, i) => (
                  <tr key={h + i}>
                    <td><strong>{h}</strong></td>
                    <td className="muted">{preview.sample.map((r) => r[i]).filter(Boolean).slice(0, 2).join(' · ')}</td>
                    <td>
                      <select className="input compact" aria-label={`Field for ${h}`} value={mapping[h] ?? ''} onChange={(e) => setMapping((m) => ({ ...m, [h]: e.target.value }))}>
                        <option value="">Don’t import</option>
                        {preview.fields.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="toolbar">
            <label className="field"><span>Existing records</span>
              <select className="input" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                <option value="create">Only create new records</option>
                <option value="both">Create new and update matches</option>
                <option value="update">Only update matches</option>
              </select>
            </label>
            {mode !== 'create' && (
              <label className="field"><span>Match on</span>
                <select className="input" value={matchOn} onChange={(e) => setMatchOn(e.target.value)}>
                  {preview.matchOn.map((m) => <option key={m} value={m}>{preview.fields.find((f) => f.name === m)?.label ?? m}</option>)}
                </select>
              </label>
            )}
          </div>
          <p className="muted" style={{ margin: 0 }}>{(file.text.split('\n').length - 1).toLocaleString('en-IN')} rows (about). New records get Original source “Import” and the file name, unless your file has those columns.</p>
          <div><button className="btn btn-primary" onClick={start} disabled={!Object.values(mapping).some(Boolean)}>Import {file.name}</button></div>
        </section>
      )}

      {status && (
        <section className="card form" aria-live="polite">
          <h2>{running ? 'Importing…' : status.status === 'done' ? 'Import finished' : 'Import stopped'}: {status.fileName}</h2>
          <div className="stats">
            <span><strong>{status.rowsTotal.toLocaleString('en-IN')}</strong> rows</span>
            <span><strong>{status.rowsCreated.toLocaleString('en-IN')}</strong> created</span>
            <span><strong>{status.rowsUpdated.toLocaleString('en-IN')}</strong> updated</span>
            <span><strong>{status.rowsFailed.toLocaleString('en-IN')}</strong> with problems</span>
          </div>
          {status.errors.length > 0 && (
            <>
              <table><thead><tr><th>Row</th><th>Problem</th></tr></thead><tbody>
                {status.errors.slice(0, 20).map((e) => <tr key={e.rowNo}><td>{e.rowNo}</td><td>{e.errors.join('; ')}</td></tr>)}
              </tbody></table>
              <a className="btn" href={`/api/imports/${status.id}/errors.csv`} download>Download all problems</a>
            </>
          )}
          {!running && <div className="toolbar"><Link className="btn btn-primary" href={`/records/${slug}?q=`}>Open {o.plural.toLowerCase()}</Link><button className="btn" onClick={() => { setStatus(null); setFile(null); setPreview(null); }}>Import another file</button></div>}
        </section>
      )}

      {past.length > 0 && (
        <section className="card">
          <h2 style={{ marginBottom: 8 }}>Your recent imports</h2>
          <table><thead><tr><th>File</th><th>Type</th><th>Created</th><th>Updated</th><th>Problems</th><th>When</th></tr></thead><tbody>
            {past.map((p) => (
              <tr key={p.id}><td>{p.fileName}</td><td>{OBJECTS.find((x) => x.key === p.objectType)?.plural}</td><td>{p.rowsCreated.toLocaleString('en-IN')}</td><td>{p.rowsUpdated.toLocaleString('en-IN')}</td>
                <td>{p.rowsFailed ? <a href={`/api/imports/${p.id}/errors.csv`} download>{p.rowsFailed.toLocaleString('en-IN')}</a> : 0}</td><td className="muted">{when(p.createdAt, true)}</td></tr>
            ))}
          </tbody></table>
        </section>
      )}
    </>
  );
}
