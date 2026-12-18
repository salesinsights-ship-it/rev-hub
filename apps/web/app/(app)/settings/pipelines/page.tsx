'use client';
import { ColoredSelect } from '@/components/colored-select';
import { useEffect, useState } from 'react';
import { isAdminRole, resetLookups, useMe, type Pipeline } from '@/components/lookups';
import { Icon } from '@/components/icons';
import { api } from '@/lib/client';
import { Badge, Button, Card, Dialog, EmptyState, IconButton, PageHeader, Skeleton, useFeedback } from '@/components/ui';

/** Admins rename, add, reorder and remove deal stages and set win probability (PRD section 3). */
export default function PipelinesSettings() {
  const me = useMe();
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null);
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [renaming, setRenaming] = useState<Pipeline | null>(null);
  const { toast, confirm } = useFeedback();
  const load = async () => { setPipelines(await api<Pipeline[]>('GET', '/pipelines')); resetLookups(); };
  useEffect(() => { load(); api<typeof products>('GET', '/products').then(setProducts); }, []);
  const [drag, setDrag] = useState<{ pipelineId: string; id: string } | null>(null);
  const [over, setOver] = useState('');
  // Drag a stage by its grip onto another open stage. The new order shows at once and goes back if saving fails.
  const reorder = async (p: Pipeline, fromId: string, toId: string) => {
    const ids = p.stages.filter((s) => s.state === 'open').map((s) => s.id);
    const next = ids.filter((x) => x !== fromId); next.splice(next.indexOf(toId), 0, fromId);
    const before = pipelines;
    setPipelines((all) => all?.map((x) => x.id !== p.id ? x : { ...x, stages: [...next.map((id) => x.stages.find((s) => s.id === id)!), ...x.stages.filter((s) => s.state !== 'open')] }) ?? all);
    try { await api('PUT', `/pipelines/${p.id}/stage-order`, { stageIds: next }); toast('Stage order saved.', 'success'); await load(); }
    catch (e) { setPipelines(before); toast(`Not saved: ${(e as Error).message}`, 'danger'); }
  };
  const run = async (fn: () => Promise<unknown>, done?: string) => { setError(''); try { await fn(); await load(); if (done) toast(done); } catch (e) { toast((e as Error).message, 'danger'); } };

  if (me && !isAdminRole(me.role)) return <Card><EmptyState icon="pipeline" title="Only CRM admins can change pipelines" /></Card>;
  return (
    <>
      <PageHeader title="Pipelines" description="One pipeline per product. Closed won and Closed lost always stay at the end. A stage with deals in it cannot be removed until they are moved." />
      {error && <p role="alert" className="error">{error}</p>}
      {!pipelines && <Card><div className="stack-sm">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={20} />)}</div></Card>}
      {pipelines?.map((p) => {
        const open = p.stages.filter((s) => s.state === 'open');
        const swap = (i: number, j: number) => { const ids = open.map((s) => s.id); [ids[i], ids[j]] = [ids[j], ids[i]]; return run(() => api('PUT', `/pipelines/${p.id}/stage-order`, { stageIds: ids })); };
        return (
          <Card key={p.id} flush label={`${p.name} pipeline`} title={<>{p.name} <span className="muted small">· {p.product}</span></>} actions={<Button size="sm" icon="edit" onClick={() => setRenaming(p)}>Rename</Button>}>
            <div className="table-wrap"><table>
              <thead><tr><th className="grip-col" aria-label="Drag to reorder" /><th>Stage</th><th>Win probability</th><th>Type</th><th /></tr></thead>
              <tbody>
                {p.stages.map((s) => {
                  const i = open.findIndex((x) => x.id === s.id);
                  return (
                    <tr key={s.id} className={drag?.id === s.id ? 'row-dragging' : over === s.id && drag && drag.id !== s.id ? 'row-over' : undefined}
                      onDragOver={(e) => { if (drag && drag.pipelineId === p.id && s.state === 'open') { e.preventDefault(); setOver(s.id); } }}
                      onDragLeave={() => setOver((o) => (o === s.id ? '' : o))}
                      onDrop={(e) => { e.preventDefault(); if (drag && drag.id !== s.id) reorder(p, drag.id, s.id); setDrag(null); setOver(''); }}>
                      <td className="grip-col">{s.state === 'open' && open.length > 1 && (
                        <span className="row-grip big" draggable title="Drag to reorder" aria-hidden
                          onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.id); const row = (e.currentTarget as HTMLElement).closest('tr'); if (row) e.dataTransfer.setDragImage(row, 20, 20); setDrag({ pipelineId: p.id, id: s.id }); }}
                          onDragEnd={() => { setDrag(null); setOver(''); }}><Icon name="grid" size={13} /></span>
                      )}</td>
                      <td><input className="input compact w-full" aria-label="Stage name" defaultValue={s.name} onBlur={(e) => { if (e.target.value !== s.name) run(() => api('PATCH', `/stages/${s.id}`, { name: e.target.value }), 'Stage renamed.'); }} /></td>
                      <td className="nowrap"><input className="input compact w-prob" aria-label={`${s.name} probability`} type="number" min={0} max={100} defaultValue={s.probability} onBlur={(e) => { if (Number(e.target.value) !== s.probability) run(() => api('PATCH', `/stages/${s.id}`, { probability: Number(e.target.value) }), 'Probability saved.'); }} /> %</td>
                      <td>{s.state === 'open' ? <Badge>Open</Badge> : s.state === 'won' ? <Badge tone="success">Closed won</Badge> : <Badge tone="danger">Closed lost</Badge>}</td>
                      <td className="nowrap">
                        {s.state === 'open' && <>
                          <IconButton size="sm" icon="chevronDown" className="flip" disabled={i === 0} onClick={() => swap(i, i - 1)} label={`Move ${s.name} up`} />
                          <IconButton size="sm" icon="chevronDown" disabled={i === open.length - 1} onClick={() => swap(i, i + 1)} label={`Move ${s.name} down`} />
                          <IconButton size="sm" icon="trash" onClick={async () => { if (await confirm({ title: `Remove the stage “${s.name}”?`, body: 'Deals must be moved out of it first.', confirm: 'Remove stage', danger: true })) run(() => api('DELETE', `/stages/${s.id}`), 'Stage removed.'); }} label={`Remove ${s.name}`} />
                        </>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
            <form className="toolbar table-foot" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const form = e.currentTarget; run(() => api('POST', `/pipelines/${p.id}/stages`, { name: f.get('name'), probability: Number(f.get('probability') || 50) }), 'Stage added.').then(() => form.reset()); }}>
              <input className="input compact grow" name="name" placeholder="New stage name" required aria-label="New stage name" />
              <input className="input compact w-prob" name="probability" type="number" min={0} max={100} placeholder="%" aria-label="Win probability" />
              <Button size="sm" icon="plus">Add stage</Button>
            </form>
          </Card>
        );
      })}
      <Card title="New pipeline">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const form = e.currentTarget; run(() => api('POST', '/pipelines', { name: f.get('name'), productId: f.get('productId') }), 'Pipeline created with the starter stages.').then(() => form.reset()); }}>
          <input className="input grow" name="name" placeholder="Pipeline name" required aria-label="Pipeline name" />
          <ColoredSelect className="input w-auto" name="productId" required aria-label="Product"><option value="">Product…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</ColoredSelect>
          <Button icon="plus">Create with starter stages</Button>
        </form>
      </Card>
      {renaming && (
        <Dialog title="Rename pipeline" onClose={() => setRenaming(null)}>
          <form className="form" onSubmit={(e) => { e.preventDefault(); const name = String(new FormData(e.currentTarget).get('name') || '').trim(); if (name) run(() => api('PATCH', `/pipelines/${renaming.id}`, { name }), 'Pipeline renamed.').then(() => setRenaming(null)); }}>
            <label className="field"><span>Name<span className="req">*</span></span><input className="input" name="name" required defaultValue={renaming.name} /></label>
            <div className="form-actions"><Button variant="primary">Save</Button><Button type="button" onClick={() => setRenaming(null)}>Cancel</Button></div>
          </form>
        </Dialog>
      )}
    </>
  );
}
