'use client';
// Report charts drawn in plain HTML and SVG (no chart library): horizontal bars, columns, a line over time,
// a single headline number, and the table underneath. One series, one colour; text stays in the text colours.
import { useEffect, useRef, useState } from 'react';

export interface ReportRow { key: string | null; label: string; value: number; count: number }
export interface ReportResult {
  rows: ReportRow[]; total: { value: number | null; count: number }; measureLabel: string; groupLabel: string | null;
  groupKind: string | null; bucket: string | null; other: { value: number; count: number; groups: number } | null;
  range: { from: string | null; to: string | null; field: string | null };
}
export type ChartType = 'bar' | 'column' | 'line' | 'table';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-02-01" as "Feb 2026", "Q1 2026", "Week of 2 Feb" and so on. */
export function periodLabel(key: string | null, bucket: string | null): string {
  if (!key) return '(No date)';
  const [y, m, d] = key.split('-').map(Number);
  switch (bucket) {
    case 'year': return String(y);
    case 'quarter': return `Q${Math.floor((m - 1) / 3) + 1} ${y}`;
    case 'month': return `${MONTHS[m - 1]} ${y}`;
    case 'week': return `Week of ${d} ${MONTHS[m - 1]} ${y}`;
    default: return `${d} ${MONTHS[m - 1]} ${y}`;
  }
}

export function makeFormat(money: boolean) {
  const full = (v: number) => money
    ? new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(v)
    : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const short = (v: number) => {
    const a = Math.abs(v);
    const s = a >= 1e7 ? `${+(v / 1e7).toFixed(1)} Cr` : a >= 1e5 ? `${+(v / 1e5).toFixed(1)} L` : a >= 1e3 ? `${+(v / 1e3).toFixed(1)}K` : `${+v.toFixed(2)}`;
    return money ? `₹${s}` : s;
  };
  return { full, short };
}

/** Rounded axis steps (0, 5K, 10K…) that cover the largest value. */
function ticks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw)!;
  const out: number[] = [];
  for (let v = 0; v < max + step / 2; v += step) out.push(+v.toFixed(10));
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

interface Tip { x: number; y: number; row: ReportRow }
function Tooltip({ tip, label, fmt, measure }: { tip: Tip | null; label: (r: ReportRow) => string; fmt: (v: number) => string; measure: string }) {
  if (!tip) return null;
  return (
    <div className="rp-tip" style={{ left: tip.x, top: tip.y }} role="status">
      <strong>{label(tip.row)}</strong>
      <span>{measure}: {fmt(tip.row.value)}</span>
      <span className="muted">{tip.row.count.toLocaleString('en-IN')} record{tip.row.count === 1 ? '' : 's'}</span>
    </div>
  );
}

export function ReportChart({ result, chart, money, compact }: { result: ReportResult; chart: ChartType; money: boolean; compact?: boolean }) {
  const fmt = makeFormat(money);
  if (!result.groupLabel) {
    return (
      <div className={`rp-hero${compact ? ' compact' : ''}`}>
        <span className="rp-hero-label">{result.measureLabel}</span>
        <span className="rp-hero-value">{result.total.value === null ? '—' : compact ? fmt.short(result.total.value) : fmt.full(result.total.value)}</span>
        <span className="rp-hero-sub">from {result.total.count.toLocaleString('en-IN')} record{result.total.count === 1 ? '' : 's'}</span>
      </div>
    );
  }
  if (result.rows.length === 0) return <p className="rp-empty">No records match these settings.</p>;
  const label = (r: ReportRow) => (result.groupKind === 'date' ? periodLabel(r.key, result.bucket) : r.label);
  const rows = compact ? result.rows.slice(0, result.groupKind === 'date' ? 24 : 6) : result.rows;
  if (chart === 'line' || (compact && chart === 'table' && result.groupKind === 'date')) return <LineChart rows={rows} label={label} fmt={fmt} measure={result.measureLabel} compact={compact} />;
  if (chart === 'column') return <ColumnChart rows={rows} label={label} fmt={fmt} measure={result.measureLabel} compact={compact} />;
  if (chart === 'table' && !compact) return null;
  return <BarChart rows={rows} label={label} fmt={fmt} measure={result.measureLabel} compact={compact} />;
}

interface Props { rows: ReportRow[]; label: (r: ReportRow) => string; fmt: ReturnType<typeof makeFormat>; measure: string; compact?: boolean }

function BarChart({ rows, label, fmt, measure, compact }: Props) {
  const max = Math.max(...rows.map((r) => r.value), 0);
  const min = Math.min(...rows.map((r) => r.value), 0);
  const span = max - min || 1;
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);
  return (
    <div className={`rp-bars${compact ? ' compact' : ''}`} ref={box} onMouseLeave={() => setTip(null)} role="img" aria-label={`${measure} by ${rows.length} groups, shown as bars. The table lists every value.`}>
      {rows.map((r, i) => {
        const left = ((Math.min(r.value, 0) - min) / span) * 100;
        const width = (Math.abs(r.value) / span) * 100;
        return (
          <div key={r.key ?? `none-${i}`} className="rp-bar-row" onMouseMove={(e) => { const b = box.current!.getBoundingClientRect(); setTip({ x: e.clientX - b.left, y: e.clientY - b.top, row: r }); }}>
            <span className="rp-bar-label" title={label(r)}>{label(r)}</span>
            <span className="rp-bar-track"><span className={`rp-bar${r.value < 0 ? ' neg' : ''}`} style={{ marginLeft: `${left}%`, width: `max(${width}%, ${r.value ? 2 : 0}px)` }} /></span>
            <span className="rp-bar-value">{fmt.short(r.value)}</span>
          </div>
        );
      })}
      {!compact && <Tooltip tip={tip} label={label} fmt={fmt.full} measure={measure} />}
    </div>
  );
}

const PAD = { top: 16, right: 12, bottom: 44, left: 56 };

function ColumnChart({ rows, label, fmt, measure, compact }: Props) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const h = compact ? 150 : 280;
  const pad = compact ? { top: 8, right: 4, bottom: 22, left: 4 } : PAD;
  const max = Math.max(...rows.map((r) => r.value), 0);
  const t = ticks(max);
  const top = t[t.length - 1] || 1;
  const iw = Math.max(0, w - pad.left - pad.right);
  const ih = h - pad.top - pad.bottom;
  const band = iw / Math.max(rows.length, 1);
  const bw = Math.min(24, Math.max(4, band * 0.6));
  const y = (v: number) => pad.top + ih - (Math.max(v, 0) / top) * ih;
  const every = Math.ceil(rows.length / Math.max(1, Math.floor(iw / 72)));
  return (
    <div className="rp-svg" ref={ref} onMouseLeave={() => setTip(null)}>
      {w > 0 && (
        <svg width={w} height={h} role="img" aria-label={`${measure} by ${rows.length} groups, shown as columns. The table lists every value.`}>
          {!compact && t.map((v) => <g key={v}><line className="rp-gridline" x1={pad.left} x2={w - pad.right} y1={y(v)} y2={y(v)} /><text className="rp-axis" x={pad.left - 8} y={y(v) + 4} textAnchor="end">{fmt.short(v)}</text></g>)}
          {compact && <line className="rp-gridline" x1={pad.left} x2={w - pad.right} y1={y(0)} y2={y(0)} />}
          {rows.map((r, i) => {
            const cx = pad.left + band * i + band / 2;
            const hh = Math.max(r.value > 0 ? 2 : 0, y(0) - y(r.value));
            const rad = Math.min(4, bw / 2, hh);
            const x0 = cx - bw / 2, y0 = y(0) - hh;
            return (
              <g key={r.key ?? `none-${i}`} onMouseMove={(e) => { const b = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect(); setTip({ x: e.clientX - b.left, y: e.clientY - b.top, row: r }); }}>
                <rect x={pad.left + band * i} y={pad.top} width={band} height={ih} fill="transparent" />
                {hh > 0 && <path className="rp-mark" d={`M${x0},${y(0)} V${y0 + rad} Q${x0},${y0} ${x0 + rad},${y0} H${x0 + bw - rad} Q${x0 + bw},${y0} ${x0 + bw},${y0 + rad} V${y(0)} Z`} />}
                {!compact && rows.length <= 12 && <text className="rp-value" x={cx} y={y0 - 6} textAnchor="middle">{fmt.short(r.value)}</text>}
                {i % every === 0 && <text className="rp-axis" x={cx} y={h - pad.bottom + 16} textAnchor="middle">{clip(label(r), Math.max(6, Math.floor((band * every) / 7)))}</text>}
              </g>
            );
          })}
        </svg>
      )}
      {!compact && <Tooltip tip={tip} label={label} fmt={fmt.full} measure={measure} />}
    </div>
  );
}

function LineChart({ rows, label, fmt, measure, compact }: Props) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const h = compact ? 150 : 280;
  const pad = compact ? { top: 10, right: 8, bottom: 22, left: 8 } : PAD;
  const max = Math.max(...rows.map((r) => r.value), 0);
  const t = ticks(max);
  const top = t[t.length - 1] || 1;
  const iw = Math.max(0, w - pad.left - pad.right);
  const ih = h - pad.top - pad.bottom;
  const x = (i: number) => pad.left + (rows.length === 1 ? iw / 2 : (iw * i) / (rows.length - 1));
  const y = (v: number) => pad.top + ih - (Math.max(v, 0) / top) * ih;
  const pts = rows.map((r, i) => `${x(i).toFixed(1)},${y(r.value).toFixed(1)}`);
  const every = Math.ceil(rows.length / Math.max(1, Math.floor(iw / 80)));
  const last = rows.length - 1;
  return (
    <div className="rp-svg" ref={ref} onMouseLeave={() => setHover(null)}>
      {w > 0 && (
        <svg width={w} height={h} role="img" aria-label={`${measure} over ${rows.length} periods, shown as a line. The table lists every value.`}
          onMouseMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); const i = Math.round(((e.clientX - b.left - pad.left) / Math.max(iw, 1)) * last); setHover(Math.min(last, Math.max(0, rows.length === 1 ? 0 : i))); }}>
          {!compact && t.map((v) => <g key={v}><line className="rp-gridline" x1={pad.left} x2={w - pad.right} y1={y(v)} y2={y(v)} /><text className="rp-axis" x={pad.left - 8} y={y(v) + 4} textAnchor="end">{fmt.short(v)}</text></g>)}
          {compact && <line className="rp-gridline" x1={pad.left} x2={w - pad.right} y1={y(0)} y2={y(0)} />}
          <path className="rp-area" d={`M${x(0)},${y(0)} L${pts.join(' L')} L${x(last)},${y(0)} Z`} />
          <polyline className="rp-line" points={pts.join(' ')} />
          {rows.map((r, i) => i % every === 0 || i === last ? <text key={i} className="rp-axis" x={x(i)} y={h - pad.bottom + 16} textAnchor={i === 0 && rows.length > 1 ? 'start' : i === last && rows.length > 1 ? 'end' : 'middle'}>{compact ? clip(label(r), 10) : label(r)}</text> : null)}
          {hover !== null && <line className="rp-cross" x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + ih} />}
          <circle className="rp-dot" cx={x(last)} cy={y(rows[last].value)} r={4} />
          {hover !== null && <circle className="rp-dot" cx={x(hover)} cy={y(rows[hover].value)} r={5} />}
          {!compact && <text className="rp-value" x={x(last)} y={y(rows[last].value) - 10} textAnchor={rows.length > 1 ? 'end' : 'middle'}>{fmt.short(rows[last].value)}</text>}
        </svg>
      )}
      {!compact && hover !== null && <Tooltip tip={{ x: x(hover), y: y(rows[hover].value), row: rows[hover] }} label={label} fmt={fmt.full} measure={measure} />}
    </div>
  );
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);

/** Every value in a table: the group, the measure, how many records, and the share of the total. */
export function ReportTable({ result, money }: { result: ReportResult; money: boolean }) {
  const fmt = makeFormat(money).full;
  const additive = /^(Number of records|Total)/.test(result.measureLabel);
  const total = result.total.value ?? 0;
  if (!result.groupLabel) return null;
  const label = (r: ReportRow) => (result.groupKind === 'date' ? periodLabel(r.key, result.bucket) : r.label);
  return (
    <div className="table-wrap">
      <table className="rp-table">
        <thead><tr><th>{result.groupLabel}</th><th className="num">{result.measureLabel}</th>{result.measureLabel !== 'Number of records' && <th className="num">Records</th>}{additive && <th className="num">Share</th>}</tr></thead>
        <tbody>
          {result.rows.map((r, i) => (
            <tr key={r.key ?? `none-${i}`}>
              <td>{label(r)}</td><td className="num">{fmt(r.value)}</td>
              {result.measureLabel !== 'Number of records' && <td className="num">{r.count.toLocaleString('en-IN')}</td>}
              {additive && <td className="num">{total ? `${((r.value / total) * 100).toFixed(1)}%` : '—'}</td>}
            </tr>
          ))}
          {result.other && <tr className="muted"><td>Other ({result.other.groups} more)</td><td className="num">{additive ? fmt(result.other.value) : '—'}</td>{result.measureLabel !== 'Number of records' && <td className="num">{result.other.count.toLocaleString('en-IN')}</td>}{additive && <td className="num">{total ? `${((result.other.value / total) * 100).toFixed(1)}%` : '—'}</td>}</tr>}
        </tbody>
        <tfoot><tr><th>Total</th><th className="num">{result.total.value === null ? '—' : fmt(result.total.value)}</th>{result.measureLabel !== 'Number of records' && <th className="num">{result.total.count.toLocaleString('en-IN')}</th>}{additive && <th className="num">100%</th>}</tr></tfoot>
      </table>
    </div>
  );
}

/** The report's rows as a CSV file the browser downloads. */
export function downloadCsv(name: string, result: ReportResult) {
  const esc = (v: unknown) => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
  const label = (r: ReportRow) => (result.groupKind === 'date' ? periodLabel(r.key, result.bucket) : r.label);
  const lines = result.groupLabel
    ? [[result.groupLabel, result.measureLabel, 'Records'], ...result.rows.map((r) => [label(r), r.value, r.count]), ...(result.other ? [[`Other (${result.other.groups} more)`, result.other.value, result.other.count]] : []), ['Total', result.total.value ?? '', result.total.count]]
    : [[result.measureLabel, 'Records'], [result.total.value ?? '', result.total.count]];
  const blob = new Blob(['﻿' + lines.map((l) => l.map(esc).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name.replace(/[^\w\- ]+/g, '').trim() || 'report'}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
