'use client';
import { ColoredSelect } from '@/components/colored-select';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/client';
import { money } from '@/lib/objects';
import { useLookups } from './lookups';
import { Alert, Button, Card, Dialog, IconButton, Skeleton, useFeedback } from './ui';

interface LineItem {
  id: string;
  productId: string | null;
  productName: string | null;
  productCode: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
  discountType: 'none' | 'percent' | 'amount';
  discountValue: number;
  taxRate: number;
  subtotal: number;
  taxAmount: number;
  total: number;
}

interface LineItemsResponse {
  currency: string;
  items: LineItem[];
  summary: { count: number; gross: number; discountTotal: number; subtotal: number; taxTotal: number; total: number };
}

export function DealLineItems({ dealId, canEdit, onChanged }: { dealId: string; canEdit: boolean; onChanged: () => void }) {
  const { toast, confirm } = useFeedback();
  const [data, setData] = useState<LineItemsResponse | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<LineItem | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<LineItemsResponse>('GET', `/deals/${dealId}/line-items`));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [dealId]);

  useEffect(() => { load(); }, [load]);

  const remove = async (item: LineItem) => {
    if (!(await confirm({ title: `Remove “${item.description}”?`, body: 'If other line items remain, the deal total updates automatically.', confirm: 'Remove', danger: true }))) return;
    try {
      await api('DELETE', `/deals/${dealId}/line-items/${item.id}`);
      toast('Line item removed.');
      await load();
      onChanged();
    } catch (e) {
      toast((e as Error).message, 'danger');
    }
  };

  return (
    <Card
      title="Line items"
      actions={canEdit && <Button size="sm" icon="plus" onClick={() => setEditing('new')}>Add item</Button>}
    >
      {error && <Alert onRetry={load}>{error}</Alert>}
      {!data && !error && <Skeleton height={64} />}
      {data && data.items.length === 0 && (
        <p className="muted small">
          No line items yet. Legacy and manual deal amounts stay as entered until you add line items.
        </p>
      )}
      {data && data.items.length > 0 && (
        <div className="li-wrap">
          <table className="li-table">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Qty</th>
                <th className="num">Price</th>
                <th className="num">Tax</th>
                <th className="num">Total</th>
                {canEdit && <th />}
              </tr>
            </thead>
            <tbody>
              {data.items.map((x) => (
                <tr key={x.id}>
                  <td>
                    <div className="li-desc">{x.description}</div>
                    {(x.productName || x.discountType !== 'none') && (
                      <div className="muted small">
                        {x.productName ?? ''}
                        {x.productName && x.discountType !== 'none' ? ' · ' : ''}
                        {x.discountType === 'percent' ? `${x.discountValue}% off` : x.discountType === 'amount' ? `${money(x.discountValue, data.currency)} off` : ''}
                      </div>
                    )}
                  </td>
                  <td className="num">{x.quantity}</td>
                  <td className="num">{money(x.unitPrice, data.currency)}</td>
                  <td className="num">{x.taxRate > 0 ? `${x.taxRate}%` : '—'}</td>
                  <td className="num"><strong>{money(x.total, data.currency)}</strong></td>
                  {canEdit && (
                    <td className="li-actions">
                      <IconButton size="sm" icon="edit" label={`Edit ${x.description}`} onClick={() => setEditing(x)} />
                      <IconButton size="sm" icon="trash" label={`Remove ${x.description}`} onClick={() => remove(x)} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="li-totals">
            <div><dt>Subtotal</dt><dd>{money(data.summary.subtotal, data.currency)}</dd></div>
            {data.summary.discountTotal > 0 && <div><dt>Discounts</dt><dd>−{money(data.summary.discountTotal, data.currency)}</dd></div>}
            {data.summary.taxTotal > 0 && <div><dt>Tax</dt><dd>{money(data.summary.taxTotal, data.currency)}</dd></div>}
            <div className="li-grand"><dt>Deal total</dt><dd>{money(data.summary.total, data.currency)}</dd></div>
          </dl>
        </div>
      )}
      {editing && data && (
        <LineItemDialog
          dealId={dealId}
          currency={data.currency}
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

function LineItemDialog({
  dealId, currency, item, onClose, onSaved,
}: { dealId: string; currency: string; item: LineItem | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const lk = useLookups();
  const { toast } = useFeedback();
  const [productId, setProductId] = useState(item?.productId ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [quantity, setQuantity] = useState(item ? String(item.quantity) : '1');
  const [unitPrice, setUnitPrice] = useState(item ? String(item.unitPrice) : '');
  const [discountType, setDiscountType] = useState<'none' | 'percent' | 'amount'>(item?.discountType ?? 'none');
  const [discountValue, setDiscountValue] = useState(item ? String(item.discountValue) : '0');
  const [taxRate, setTaxRate] = useState(item ? String(item.taxRate) : '0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const q = Math.max(0, Number(quantity) || 0);
  const p = Math.max(0, Number(unitPrice) || 0);
  const dv = Math.max(0, Number(discountValue) || 0);
  const tr = Math.max(0, Number(taxRate) || 0);
  const gross = Math.round(q * p * 100) / 100;
  const disc = discountType === 'percent' ? Math.round(gross * (dv / 100) * 100) / 100 : discountType === 'amount' ? Math.min(gross, dv) : 0;
  const sub = Math.max(0, Math.round((gross - disc) * 100) / 100);
  const tax = Math.round(sub * (tr / 100) * 100) / 100;
  const total = Math.round((sub + tax) * 100) / 100;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    const body = {
      productId: productId || null,
      description,
      quantity: Number(quantity),
      unitPrice: Number(unitPrice),
      discountType,
      discountValue: discountType === 'none' ? 0 : Number(discountValue || 0),
      taxRate: Number(taxRate || 0),
    };
    try {
      if (item) await api('PATCH', `/deals/${dealId}/line-items/${item.id}`, body);
      else await api('POST', `/deals/${dealId}/line-items`, body);
      toast(item ? 'Line item updated.' : 'Line item added.');
      await onSaved();
    } catch (x) {
      setError(x instanceof ApiError ? x.message : 'Could not save line item');
      setBusy(false);
    }
  };

  return (
    <Dialog title={item ? 'Edit line item' : 'Add line item'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Product (optional)</span>
          <ColoredSelect className="input" value={productId} onChange={(e) => {
            const id = e.target.value;
            setProductId(id);
            if (!description && id) {
              const prod = lk?.products.find((pr) => pr.id === id);
              if (prod) setDescription(prod.name);
            }
          }}>
            <option value="">Custom service / item</option>
            {lk?.products.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
          </ColoredSelect>
        </label>
        <label className="field">
          <span>Description<span className="req">*</span></span>
          <input className="input" required maxLength={255} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="For example: TDC annual school license" autoFocus />
        </label>
        <div className="form-grid">
          <label className="field"><span>Quantity<span className="req">*</span></span><input className="input" type="number" min="0.01" step="0.01" required value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label>
          <label className="field"><span>Unit price ({currency})<span className="req">*</span></span><input className="input" type="number" min="0" step="0.01" required value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} /></label>
        </div>
        <div className="form-grid">
          <label className="field">
            <span>Discount</span>
            <ColoredSelect className="input" value={discountType} onChange={(e) => setDiscountType(e.target.value as 'none' | 'percent' | 'amount')}>
              <option value="none">No discount</option>
              <option value="percent">Percentage (%)</option>
              <option value="amount">Flat amount ({currency})</option>
            </ColoredSelect>
          </label>
          {discountType !== 'none' && (
            <label className="field">
              <span>{discountType === 'percent' ? 'Discount (%)' : `Discount (${currency})`}</span>
              <input className="input" type="number" min="0" max={discountType === 'percent' ? 100 : undefined} step="0.01" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} />
            </label>
          )}
          <label className="field"><span>Tax rate (%)</span><input className="input" type="number" min="0" max="100" step="0.01" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} /></label>
        </div>
        <div className="li-preview">
          <span>Subtotal: <strong>{money(sub, currency)}</strong></span>
          <span>Tax: <strong>{money(tax, currency)}</strong></span>
          <span>Total: <strong>{money(total, currency)}</strong></span>
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <Button variant="primary" loading={busy}>{item ? 'Save item' : 'Add item'}</Button>
          <Button type="button" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}
