'use client';
import { useEffect, useState } from 'react';
import { isAdminRole, resetLookups, useMe, type Pipeline } from '@/components/lookups';
import { api } from '@/lib/client';

/** Admins rename, add, reorder and remove deal stages and set win probability (PRD section 3). */
export default function PipelinesSettings() {
  const me = useMe();
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null);
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const load = async () => { setPipelines(await api<Pipeline[]>('GET', '/pipelines')); resetLookups(); };
  useEffect(() => { load(); api<typeof products>('GET', '/products').then(setProducts); }, []);
  const run = async (fn: () => Promise<unknown>) => { setError(''); try { await fn(); await load(); } catch (e) { setError((e as Error).message); } };

  if (me && !isAdminRole(me.role)) return <p>Only CRM admins can change pipelines.</p>;
  return (
    <>
      <h1>Pipelines</h1>
      <p className="muted" style={{ margin: 0 }}>One pipeline per product. Closed won and Closed lost always stay at the end. A stage with deals in it cannot be removed until they are moved.</p>
      {error && <p role="alert" className="error">{error}</p>}
      {pipelines?.map((p) => {
        const open = p.stages.filter((s) => s.state === 'open');
        const swap = (i: number, j: number) => { const ids = open.map((s) => s.id); [ids[i], ids[j]] = [ids[j], ids[i]]; return run(() => api('PUT', `/pipelines/${p.id}/stage-order`, { stageIds: ids })); };
        return (
          <section key={p.id} className="card" aria-label={`${p.name} pipeline`}>
            <div className="row-between" style={{ marginBottom: 8 }}>
              <h2>{p.name} <span className="muted">· product {p.product}</span></h2>
              <button className="btn" onClick={() => { const name = window.prompt('Pipeline name', p.name); if (name) run(() => api('PATCH', `/pipelines/${p.id}`, { name })); }}>Rename</button>
            </div>
            <table>
              <thead><tr><th>Stage</th><th>Win probability</th><th>Type</th><th /></tr></thead>
              <tbody>
                {p.stages.map((s) => {
                  const i = open.findIndex((x) => x.id === s.id);
                  return (
                    <tr key={s.id}>
                      <td><input className="input" aria-label="Stage name" defaultValue={s.name} onBlur={(e) => { if (e.target.value !== s.name) run(() => api('PATCH', `/stages/${s.id}`, { name: e.target.value })); }} /></td>
                      <td><input className="input" aria-label={`${s.name} probability`} type="number" min={0} max={100} defaultValue={s.probability} style={{ width: 90 }} onBlur={(e) => { if (Number(e.target.value) !== s.probability) run(() => api('PATCH', `/stages/${s.id}`, { probability: Number(e.target.value) })); }} />%</td>
                      <td>{s.state === 'open' ? 'Open' : s.state === 'won' ? <span className="pill active">Closed won</span> : <span className="pill">Closed lost</span>}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {s.state === 'open' && <>
                          <button className="link-btn" disabled={i === 0} onClick={() => swap(i, i - 1)} aria-label={`Move ${s.name} up`}>↑</button>
                          <button className="link-btn" disabled={i === open.length - 1} onClick={() => swap(i, i + 1)} aria-label={`Move ${s.name} down`}>↓</button>
                          <button className="link-btn" onClick={() => { if (window.confirm(`Remove the stage “${s.name}”?`)) run(() => api('DELETE', `/stages/${s.id}`)); }}>Remove</button>
                        </>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <form className="toolbar" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const form = e.currentTarget; run(() => api('POST', `/pipelines/${p.id}/stages`, { name: f.get('name'), probability: Number(f.get('probability') || 50) })).then(() => form.reset()); }}>
              <input className="input" name="name" placeholder="New stage name" required style={{ maxWidth: 240 }} />
              <input className="input" name="probability" type="number" min={0} max={100} placeholder="Probability %" style={{ maxWidth: 140 }} />
              <button className="btn">Add stage</button>
            </form>
          </section>
        );
      })}
      <form className="card toolbar" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const form = e.currentTarget; run(() => api('POST', '/pipelines', { name: f.get('name'), productId: f.get('productId') })).then(() => form.reset()); }}>
        <h2 style={{ width: '100%' }}>New pipeline</h2>
        <input className="input" name="name" placeholder="Pipeline name" required style={{ maxWidth: 240 }} />
        <select className="input" name="productId" required style={{ maxWidth: 200 }}><option value="">Product…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <button className="btn">Create with starter stages</button>
      </form>
    </>
  );
}
