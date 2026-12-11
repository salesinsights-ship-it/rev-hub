'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdvancedFilterBuilder, FilterSummaryChips, QuickFilterStrip, countFilterConditions, encodeAdvancedFilter,
  type FilterGroup,
} from '@/components/advanced-filter-builder';
import { Icon } from '@/components/icons';
import { useFilterFields, useLookups } from '@/components/lookups';
import { AnimatedBar, CountUp, StaggerGrid, StaggerItem } from '@/components/motion';
import { Alert, Badge, Button, ButtonLink, Card, EmptyState, PageHeader, Skeleton, toneFor } from '@/components/ui';
import { api, qs } from '@/lib/client';
import { money } from '@/lib/objects';

interface PeriodRow { key: string; label: string; openCount: number; openAmountInr: number; weightedForecastInr: number; wonCount: number; wonAmountInr: number }
interface StageRow { stageId: string; stageName: string; pipelineName: string; state: string; probability: number; count: number; amountInr: number; weightedInr: number }
interface OwnerRow { ownerId: string; ownerName: string; openCount: number; openAmountInr: number; weightedForecastInr: number; wonCount: number; wonAmountInr: number }
interface ProductRow { productId: string; productName: string; openCount: number; openAmountInr: number; weightedForecastInr: number; wonCount: number; wonAmountInr: number }
interface ForecastData {
  period: 'month' | 'quarter';
  summary: {
    dealCount: number; openCount: number; openAmountInr: number; weightedForecastInr: number;
    wonCount: number; wonAmountInr: number; lostCount: number; lostAmountInr: number;
    missingAmountCount: number; missingCloseDateCount: number;
  };
  byPeriod: PeriodRow[];
  byStage: StageRow[];
  byOwner: OwnerRow[];
  byProduct: ProductRow[];
}

export default function DealForecastPage() {
  const lk = useLookups();
  const filterFields = useFilterFields('deals');
  const [pipelineId, setPipelineId] = useState('');
  const [productId, setProductId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [period, setPeriod] = useState<'month' | 'quarter'>('month');
  const [advFilter, setAdvFilter] = useState<FilterGroup | null>(null);
  const [data, setData] = useState<ForecastData | null>(null);
  const [error, setError] = useState('');
  const seqRef = useRef(0);

  const afParam = encodeAdvancedFilter(advFilter);
  const load = useCallback(async (signal?: AbortSignal) => {
    const seq = ++seqRef.current;
    setError('');
    try {
      const res = await api<ForecastData>('GET', `/forecast?${qs({ pipelineId, productId, ownerId, period, af: afParam || undefined })}`, undefined, undefined, signal);
      if (seq === seqRef.current) setData(res);
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      setError((e as Error).message);
    }
  }, [pipelineId, productId, ownerId, period, afParam]);

  useEffect(() => {
    const ctrl = new AbortController();
    void load(ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  const s = data?.summary;
  const maxPeriod = Math.max(1, ...(data?.byPeriod.map((x) => x.weightedForecastInr + x.wonAmountInr) ?? [1]));

  return (
    <>
      <PageHeader
        title="Revenue & forecast"
        description="Calculated live from your deals using stage win probabilities and INR totals. Legacy deals without line items use their saved amount."
        actions={
          <>
            <div className="segmented" role="group" aria-label="Forecast period">
              <button type="button" aria-pressed={period === 'month'} onClick={() => setPeriod('month')}>Monthly</button>
              <button type="button" aria-pressed={period === 'quarter'} onClick={() => setPeriod('quarter')}>Quarterly</button>
            </div>
            <select className="input" aria-label="Filter by product" value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">All products</option>
              {lk?.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select className="input" aria-label="Filter by pipeline" value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
              <option value="">All pipelines</option>
              {lk?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select className="input" aria-label="Filter by owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              <option value="">All owners</option>
              {lk?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
            {filterFields && <AdvancedFilterBuilder title="Filter forecast deals" fields={filterFields} value={advFilter} onApply={setAdvFilter} />}
            <ButtonLink href="/deals/board" icon="board">Board</ButtonLink>
            <ButtonLink href="/records/deals" icon="table">Table</ButtonLink>
          </>
        }
      />

      <div className="card card-flush mb-3">
        <QuickFilterStrip moduleKey="deal" value={advFilter} onChange={setAdvFilter} />
        {filterFields && <FilterSummaryChips fields={filterFields} value={advFilter} onChange={setAdvFilter} />}
      </div>

      {error && <Alert onRetry={() => void load()}>Could not load forecast: {error}</Alert>}

      {!data && !error && (
        <div className="stat-row">
          {Array.from({ length: 4 }, (_, i) => <div key={i} className="stat"><Skeleton width="60%" height={14} /><Skeleton width="80%" height={28} /></div>)}
        </div>
      )}

      {data && s && s.dealCount === 0 && (
        <Card>
          <EmptyState
            icon="deal"
            title={pipelineId || productId || ownerId || countFilterConditions(advFilter) > 0 ? 'No deals match your filters' : 'No deals to forecast yet'}
            action={pipelineId || productId || ownerId || countFilterConditions(advFilter) > 0
              ? <Button size="sm" onClick={() => { setPipelineId(''); setProductId(''); setOwnerId(''); setAdvFilter(null); }}>Reset filters</Button>
              : <ButtonLink href="/records/deals?new=1" variant="primary" size="sm" icon="plus">New deal</ButtonLink>}
          >
            Create deals or adjust your filters to see weighted forecasts by close period, stage, owner, and product.
          </EmptyState>
        </Card>
      )}

      {data && s && s.dealCount > 0 && (
        <>
          <StaggerGrid className="stat-row">
            <StaggerItem>
              <div className="stat">
                <div className="stat-top"><span className="label">Open pipeline</span><span className="stat-icon" aria-hidden><Icon name="deal" size={14} /></span></div>
                <span className="value"><CountUp value={s.openAmountInr} format={(n) => money(n) || '₹0'} /></span>
                <span className="sub">{s.openCount} open deal{s.openCount === 1 ? '' : 's'}</span>
              </div>
            </StaggerItem>
            <StaggerItem>
              <div className="stat">
                <div className="stat-top"><span className="label">Weighted forecast</span><span className="stat-icon" aria-hidden><Icon name="pipeline" size={14} /></span></div>
                <span className="value"><CountUp value={s.weightedForecastInr} format={(n) => money(n) || '₹0'} /></span>
                <span className="sub">Sum of amount × stage probability</span>
              </div>
            </StaggerItem>
            <StaggerItem>
              <div className="stat">
                <div className="stat-top"><span className="label">Closed won</span><span className="stat-icon" aria-hidden><Icon name="check" size={14} /></span></div>
                <span className="value"><CountUp value={s.wonAmountInr} format={(n) => money(n) || '₹0'} /></span>
                <span className="sub">{s.wonCount} won · {s.lostCount} lost ({money(s.lostAmountInr) || '₹0'})</span>
              </div>
            </StaggerItem>
            <StaggerItem>
              <div className="stat">
                <div className="stat-top"><span className="label">Forecast completeness</span><span className="stat-icon" aria-hidden><Icon name="info" size={14} /></span></div>
                <span className={`value${s.missingAmountCount || s.missingCloseDateCount ? ' alert' : ''}`}>
                  {s.missingAmountCount + s.missingCloseDateCount === 0 ? 'Complete' : `${s.missingAmountCount + s.missingCloseDateCount} gaps`}
                </span>
                <span className="sub">{s.missingAmountCount} without amount · {s.missingCloseDateCount} open without close date</span>
              </div>
            </StaggerItem>
          </StaggerGrid>

          <div className="home-grid">
            <Card title={`By expected close ${period}`}>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Period</th>
                      <th className="num">Open deals</th>
                      <th className="num">Open value</th>
                      <th className="num">Weighted</th>
                      <th className="num">Closed won</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byPeriod.map((r) => {
                      const pct = Math.min(100, Math.round(((r.weightedForecastInr + r.wonAmountInr) / maxPeriod) * 100));
                      return (
                        <tr key={r.key}>
                          <td>
                            <strong>{r.label}</strong>
                            <div className="fc-bar"><AnimatedBar percent={pct} /></div>
                          </td>
                          <td className="num">{r.openCount}</td>
                          <td className="num">{money(r.openAmountInr) || '₹0'}</td>
                          <td className="num"><strong>{money(r.weightedForecastInr) || '₹0'}</strong></td>
                          <td className="num">{money(r.wonAmountInr) || '₹0'} ({r.wonCount})</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title="By product">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th className="num">Open</th>
                      <th className="num">Weighted</th>
                      <th className="num">Won</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byProduct.map((r) => (
                      <tr key={r.productId}>
                        <td><strong>{r.productName}</strong></td>
                        <td className="num">{money(r.openAmountInr) || '₹0'} ({r.openCount})</td>
                        <td className="num"><strong>{money(r.weightedForecastInr) || '₹0'}</strong></td>
                        <td className="num">{money(r.wonAmountInr) || '₹0'} ({r.wonCount})</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>

          <div className="home-grid">
            <Card title="By stage">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Stage</th>
                      <th className="num">Prob.</th>
                      <th className="num">Deals</th>
                      <th className="num">Total</th>
                      <th className="num">Weighted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byStage.map((r) => (
                      <tr key={r.stageId}>
                        <td>
                          <Badge tone={toneFor(r.state)}>{r.stageName}</Badge>
                          {!pipelineId && r.pipelineName && <span className="muted small"> · {r.pipelineName}</span>}
                        </td>
                        <td className="num">{r.probability}%</td>
                        <td className="num">{r.count}</td>
                        <td className="num">{money(r.amountInr) || '₹0'}</td>
                        <td className="num"><strong>{money(r.weightedInr) || '₹0'}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title="By owner">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Owner</th>
                      <th className="num">Open</th>
                      <th className="num">Weighted</th>
                      <th className="num">Won</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byOwner.map((r) => (
                      <tr key={r.ownerId}>
                        <td><strong>{r.ownerName}</strong></td>
                        <td className="num">{money(r.openAmountInr) || '₹0'} ({r.openCount})</td>
                        <td className="num"><strong>{money(r.weightedForecastInr) || '₹0'}</strong></td>
                        <td className="num">{money(r.wonAmountInr) || '₹0'} ({r.wonCount})</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
