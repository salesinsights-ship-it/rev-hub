'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useLookups, useMe } from '@/components/lookups';
import { api, qs } from '@/lib/client';
import { money, when } from '@/lib/objects';

interface Card { id: string; name: string; amount: number | null; currency: string; closeDate: string | null; ownerId: string | null; daysInStage: number }
interface Column { id: string; name: string; probability: number; state: 'open' | 'won' | 'lost'; total: number; deals: Card[] }
interface Board { pipeline: { id: string; name: string }; canEdit: boolean; stages: Column[] }
interface Pending { card: Card; to: Column }

/** Deals as a Kanban board (FR-DL-2): drag a card to change its stage. */
export default function DealBoard() {
  const lk = useLookups();
  const me = useMe();
  const [pipelineId, setPipelineId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [board, setBoard] = useState<Board | null>(null);
  const [dragging, setDragging] = useState<Card | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { if (!pipelineId && lk?.pipelines[0]) setPipelineId(lk.pipelines[0].id); }, [lk, pipelineId]);
  const load = useCallback(async () => {
    if (!pipelineId) return;
    setBoard(await api<Board>('GET', `/pipelines/${pipelineId}/board?${qs({ ownerId })}`));
  }, [pipelineId, ownerId]);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [load]);

  async function move(card: Card, to: Column, extra: Record<string, unknown> = {}) {
    setError('');
    try {
      await api('PATCH', `/records/deals/${card.id}`, { stageId: to.id, ...extra });
      setPending(null);
      await load();
    } catch (e) {
      const msg = (e as Error).message;
      if (/lost reason|amount and close date/.test(msg) && Object.keys(extra).length === 0) setPending({ card, to });
      else setError(msg);
    }
  }

  const users = Object.fromEntries((lk?.users ?? []).map((u) => [u.id, u.name]));
  return (
    <>
      <div className="row-between">
        <h1>Deals</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <select className="input" aria-label="Pipeline" value={pipelineId} onChange={(e) => setPipelineId(e.target.value)} style={{ width: 'auto' }}>
            {lk?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name} pipeline</option>)}
          </select>
          <select className="input" aria-label="Owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} style={{ width: 'auto' }}>
            <option value="">Everyone I can see</option>
            {me && <option value={me.id}>My deals</option>}
          </select>
          <Link className="btn" href="/records/deals">Table view</Link>
        </div>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {board && !board.canEdit && <p className="muted" style={{ margin: 0 }}>Your role can look at deals but not move them.</p>}
      <div className="board" aria-label={`${board?.pipeline.name ?? ''} pipeline`}>
        {board?.stages.map((s) => (
          <section key={s.id} className={`lane ${s.state}`} aria-label={s.name}
            onDragOver={(e) => { if (dragging && board.canEdit) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); if (dragging && dragging && s.deals.every((d) => d.id !== dragging.id)) move(dragging, s); setDragging(null); }}>
            <header>
              <strong>{s.name}</strong>
              <span className="muted">{s.deals.length} · {money(s.total)} · {s.probability}%</span>
            </header>
            {s.deals.map((d) => (
              <article key={d.id} className="deal-card" draggable={board.canEdit} onDragStart={() => setDragging(d)} onDragEnd={() => setDragging(null)}>
                <Link href={`/records/deals/${d.id}`}>{d.name}</Link>
                <span>{d.amount !== null ? money(d.amount, d.currency) : <span className="muted">No amount</span>}</span>
                <span className="muted">{d.closeDate ? `Close ${when(d.closeDate)}` : 'No close date'}</span>
                <span className="muted">{d.ownerId ? users[d.ownerId] ?? '' : 'No owner'} · {d.daysInStage} day{d.daysInStage === 1 ? '' : 's'} in stage</span>
                {board.canEdit && (
                  <select className="input compact" aria-label={`Move ${d.name}`} value={s.id} onChange={(e) => { const to = board.stages.find((x) => x.id === e.target.value); if (to) move(d, to); }}>
                    {board.stages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                )}
              </article>
            ))}
          </section>
        ))}
      </div>
      {pending && <CloseDialog pending={pending} onCancel={() => setPending(null)} onSave={(extra) => move(pending.card, pending.to, extra)} />}
    </>
  );
}

/** Closed lost needs a reason; Closed won needs the amount and close date (FR-DL-3). */
function CloseDialog({ pending, onCancel, onSave }: { pending: Pending; onCancel: () => void; onSave: (extra: Record<string, unknown>) => void }) {
  const won = pending.to.state === 'won';
  const [amount, setAmount] = useState(pending.card.amount?.toString() ?? '');
  const [closeDate, setCloseDate] = useState(pending.card.closeDate ?? new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const submit = (e: FormEvent) => { e.preventDefault(); onSave(won ? { amount, closeDate } : { lostReason: reason }); };
  return (
    <div className="drawer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={`Move to ${pending.to.name}`}>
        <h2>Move “{pending.card.name}” to {pending.to.name}</h2>
        <form className="form" onSubmit={submit}>
          {won ? (
            <>
              <label className="field"><span>Amount *</span><input className="input" type="number" min={0} step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
              <label className="field"><span>Close date *</span><input className="input" type="date" required value={closeDate} onChange={(e) => setCloseDate(e.target.value)} /></label>
            </>
          ) : (
            <label className="field"><span>Lost reason *</span><input className="input" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: budget, went with a competitor" /></label>
          )}
          <div style={{ display: 'flex', gap: 8 }}><button className="btn btn-primary">Move deal</button><button type="button" className="btn" onClick={onCancel}>Cancel</button></div>
        </form>
      </aside>
    </div>
  );
}
