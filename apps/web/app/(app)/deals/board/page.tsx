'use client';
import { ColoredSelect } from '@/components/colored-select';
import { hue } from '@/lib/hue';
import { Monogram } from '@/components/identity';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AdvancedFilterBuilder, FilterSummaryChips, QuickFilterStrip, countFilterConditions, encodeAdvancedFilter,
  type FilterGroup,
} from '@/components/advanced-filter-builder';
import { useFilterFields, useLookups, useMe } from '@/components/lookups';
import { api, qs } from '@/lib/client';
import { money, when } from '@/lib/objects';
import { Alert, Button, ButtonLink, Dialog, EmptyState, PageHeader, Skeleton, useFeedback } from '@/components/ui';

interface Card { id: string; name: string; amount: number | null; currency: string; closeDate: string | null; ownerId: string | null; daysInStage: number }
interface Column { id: string; name: string; probability: number; state: 'open' | 'won' | 'lost'; total: number; count: number; more: number; deals: Card[] }
interface Board { pipeline: { id: string; name: string }; canEdit: boolean; stages: Column[] }
interface Pending { card: Card; to: Column }

/** Deals as a Kanban board (FR-DL-2): drag a card to change its stage. */
export default function DealBoard() {
  const lk = useLookups();
  const me = useMe();
  const filterFields = useFilterFields('deals');
  const [pipelineId, setPipelineId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [advFilter, setAdvFilter] = useState<FilterGroup | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [dragging, setDragging] = useState<Card | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState('');
  const [over, setOver] = useState('');
  const [justMoved, setJustMoved] = useState('');
  const seqRef = useRef(0);
  const { toast } = useFeedback();

  useEffect(() => { if (!pipelineId && lk?.pipelines[0]) setPipelineId(lk.pipelines[0].id); }, [lk, pipelineId]);
  const afParam = encodeAdvancedFilter(advFilter);
  const load = useCallback(async (signal?: AbortSignal) => {
    if (!pipelineId) return;
    const seq = ++seqRef.current;
    const res = await api<Board>('GET', `/pipelines/${pipelineId}/board?${qs({ ownerId, af: afParam || undefined })}`, undefined, undefined, signal);
    if (seq === seqRef.current) setBoard(res);
  }, [pipelineId, ownerId, afParam]);
  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal).catch((e) => {
      if ((e as Error).name === 'AbortError') return;
      setError((e as Error).message);
    });
    return () => ctrl.abort();
  }, [load]);

  // Moves show at once (optimistic) and are saved through the normal record update; if the save fails, the card goes
  // back where it was. Closing a deal as won or lost may need more details, which the dialog below asks for.
  async function move(card: Card, to: Column, extra: Record<string, unknown> = {}) {
    setError('');
    const before = board;
    if (before) setBoard(moveLocally(before, card.id, to.id));
    setJustMoved(card.id);
    try {
      await api('PATCH', `/records/deals/${card.id}`, { stageId: to.id, ...extra });
      setPending(null);
      if (to.state === 'won') setWon(card.id + Date.now());
      toast(to.state === 'won' ? 'Deal won! ' + card.name : `“${card.name}” moved to ${to.name}.`, 'success');
      await load();
    } catch (e) {
      if (before) setBoard(before);
      const msg = (e as Error).message;
      if (/lost reason|amount and close date/.test(msg) && Object.keys(extra).length === 0) setPending({ card, to });
      else toast(`Not moved: ${msg}`, 'danger');
    } finally {
      setTimeout(() => setJustMoved((id) => (id === card.id ? '' : id)), 900);
    }
  }

  const [won, setWon] = useState('');
  const users = Object.fromEntries((lk?.users ?? []).map((u) => [u.id, u.name]));
  const openTotal = board?.stages.filter((s) => s.state === 'open').reduce((a, s) => a + Number(s.total || 0), 0) ?? 0;
  const openCount = board?.stages.filter((s) => s.state === 'open').reduce((a, s) => a + s.count, 0) ?? 0;
  return (
    <>
      <PageHeader title="Deals"
        description={board ? `${openCount} open deal${openCount === 1 ? '' : 's'} worth ${money(openTotal)} in ${board.pipeline.name}.${board.canEdit ? ' Drag a card, or pick a stage on it, to move it.' : ' Your role can look at deals but not move them.'}` : undefined}
        actions={<>
          <ColoredSelect className="input" aria-label="Pipeline" value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
            {lk?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name} pipeline</option>)}
          </ColoredSelect>
          <div className="segmented" role="group" aria-label="Whose deals">
            <button type="button" aria-pressed={ownerId === ''} onClick={() => setOwnerId('')}>Everyone</button>
            <button type="button" aria-pressed={!!me && ownerId === me.id} onClick={() => me && setOwnerId(me.id)}>Mine</button>
          </div>
          {filterFields && <AdvancedFilterBuilder title="Filter deals" fields={filterFields} value={advFilter} onApply={setAdvFilter} />}
          <ButtonLink href="/records/deals" icon="table">Table</ButtonLink>
          <ButtonLink href="/deals/forecast" icon="deal">Forecast</ButtonLink>
          {board?.canEdit && <ButtonLink href="/records/deals?new=1" variant="primary" icon="plus">New deal</ButtonLink>}
        </>} />
      {won && <div className="won-burst" aria-hidden key={won} onAnimationEnd={() => setWon('')}>
        {Array.from({ length: 16 }, (_, i) => <i key={i} style={{ transform: 'rotate(' + (i * 22.5) + 'deg)' }} />)}
      </div>}
      <div className="card card-flush" style={{ marginBottom: 12 }}>
        <QuickFilterStrip moduleKey="deal" value={advFilter} onChange={setAdvFilter} />
        {filterFields && <FilterSummaryChips fields={filterFields} value={advFilter} onChange={setAdvFilter} />}
      </div>
      {error && <Alert onRetry={() => { setError(''); load().catch((e) => setError(e.message)); }}>{error}</Alert>}
      {!board && !error && <div className="board" aria-busy="true">{Array.from({ length: 5 }, (_, i) => <div key={i} className="lane"><Skeleton width="60%" /><Skeleton height={80} /><Skeleton height={80} /></div>)}</div>}
      {board && board.stages.every((s) => s.count === 0) && (
        <EmptyState icon="deal" title={ownerId || countFilterConditions(advFilter) > 0 ? 'No matching deals in this pipeline' : 'No deals in this pipeline yet'}
          action={ownerId || countFilterConditions(advFilter) > 0 ? <Button size="sm" onClick={() => { setOwnerId(''); setAdvFilter(null); }}>Reset filters</Button> : board.canEdit ? <ButtonLink href="/records/deals?new=1" variant="primary" size="sm" icon="plus">New deal</ButtonLink> : undefined}>
          {ownerId || countFilterConditions(advFilter) > 0 ? 'Try removing a filter condition or selecting another pipeline.' : 'Deals also appear here when a lead is qualified.'}
        </EmptyState>
      )}
      {board && board.stages.some((s) => s.count > 0) && (
        <div className="board" aria-label={`${board.pipeline.name} pipeline`}>
          {board.stages.map((s) => (
            <section key={s.id} data-hue={hue(s.state === 'open' ? s.name : s.state)} className={`lane ${s.state}${over === s.id ? ' drop' : ''}${dragging ? ' armed' : ''}`} aria-label={`${s.name}, ${s.count} deals`}
              onDragOver={(e) => { if (dragging && board.canEdit) { e.preventDefault(); setOver(s.id); } }}
              onDragLeave={() => setOver((o) => (o === s.id ? '' : o))}
              onDrop={(e) => { e.preventDefault(); setOver(''); if (dragging && s.deals.every((d) => d.id !== dragging.id)) move(dragging, s); setDragging(null); }}>
              <header>
                <span className="lane-name">{s.name}<span className="lane-count">{s.count}</span></span>
                <span className="probability" aria-hidden><i style={{ width: s.probability + '%' }} /></span>
                <span className="lane-sum">{money(s.total) || '₹0'} · {s.probability}%</span>
              </header>
              {over === s.id && dragging && s.deals.every((d) => d.id !== dragging.id) && <div className="drop-slot" aria-hidden>Drop to move here</div>}
              {s.deals.length === 0 && !(over === s.id && dragging) && <div className="lane-empty">No deals</div>}
              {s.deals.map((d) => (
                <article key={d.id} className={`deal-card${dragging?.id === d.id ? ' dragging' : ''}${justMoved === d.id ? ' moved' : ''}`} draggable={board.canEdit}
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', d.id); setDragging(d); }} onDragEnd={() => { setDragging(null); setOver(''); }}>
                  <Link href={`/records/deals/${d.id}`}>{d.name}</Link>
                  <span className="amount">{d.amount !== null ? money(d.amount, d.currency) : <span className="muted">No amount</span>}</span>
                  <span className="meta"><span>{d.ownerId && users[d.ownerId] && <Monogram name={users[d.ownerId]!} />}{d.ownerId ? users[d.ownerId] ?? '' : 'No owner'}</span><span>{d.daysInStage}d in stage</span></span>
                  {d.closeDate && <span className="meta"><span>Close {when(d.closeDate)}</span></span>}
                  {board.canEdit && (
                    <ColoredSelect className="input compact" aria-label={`Move ${d.name} to stage`} value={s.id} onChange={(e) => { const to = board.stages.find((x) => x.id === e.target.value); if (to) move(d, to); }}>
                      {board.stages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </ColoredSelect>
                  )}
                </article>
              ))}
              {s.more > 0 && (
                <Link className="lane-more" href={`/records/deals?${qs({ pipelineId: board.pipeline.id, ownerId })}`}>
                  {s.more} more not shown here. See them all in the table.
                </Link>
              )}
            </section>
          ))}
        </div>
      )}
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
    <Dialog title={`Move “${pending.card.name}” to ${pending.to.name}`} description={won ? 'A won deal needs its final amount and close date.' : 'Say why it was lost, so the team can learn from it.'} onClose={onCancel}>
      <form className="form" onSubmit={submit}>
        {won ? (
          <div className="form-grid">
            <label className="field"><span>Amount<span className="req">*</span></span><input className="input" type="number" min={0} step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <label className="field"><span>Close date<span className="req">*</span></span><input className="input" type="date" required value={closeDate} onChange={(e) => setCloseDate(e.target.value)} /></label>
          </div>
        ) : (
          <label className="field"><span>Lost reason<span className="req">*</span></span><input className="input" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: budget, went with a competitor" /></label>
        )}
        <div className="form-actions"><Button variant="primary">Move deal</Button><Button type="button" onClick={onCancel}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}

/** The board with one card taken out of its lane and put at the top of another, counts and INR totals adjusted. */
function moveLocally(b: Board, cardId: string, toId: string): Board {
  const from = b.stages.find((s) => s.deals.some((d) => d.id === cardId));
  const card = from?.deals.find((d) => d.id === cardId);
  if (!from || !card || from.id === toId) return b;
  const inr = card.currency === 'INR' && card.amount !== null ? Number(card.amount) : 0;
  return {
    ...b,
    stages: b.stages.map((s) => s.id === from.id ? { ...s, deals: s.deals.filter((d) => d.id !== cardId), count: s.count - 1, total: Number(s.total || 0) - inr }
      : s.id === toId ? { ...s, deals: [{ ...card, daysInStage: 0 }, ...s.deals], count: s.count + 1, total: Number(s.total || 0) + inr } : s),
  };
}
