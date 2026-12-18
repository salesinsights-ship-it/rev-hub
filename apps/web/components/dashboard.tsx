'use client';
// Small, hand-drawn charts for the home dashboard. Plain SVG and CSS (no chart library): they follow the theme tokens,
// animate in once, respect reduced motion, and carry text alternatives for screen readers.
import { hue } from '@/lib/hue';
import Link from 'next/link';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';

/** A tiny trend line with a soft fill, for metric cards. */
export function Sparkline({ values, label, color = 'var(--c1)' }: { values: number[]; label: string; color?: string }) {
  const id = useId().replace(/:/g, '');
  if (values.length < 2) return null;
  const w = 120, h = 36, max = Math.max(1, ...values), step = w / (values.length - 1);
  const pts = values.map((v, i) => [i * step, h - 3 - (v / max) * (h - 8)] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <defs><linearGradient id={`g${id}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".28" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${line} L${w},${h} L0,${h} Z`} fill={`url(#g${id})`} />
      <path className="spark-line" d={line} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      <circle cx={pts[pts.length - 1]![0]} cy={pts[pts.length - 1]![1]} r="2.6" fill={color} />
    </svg>
  );
}

/** Change against the previous period, only when there is something to compare with. */
export function Delta({ now, before, suffix = 'vs prior 30 days' }: { now: number; before: number; suffix?: string }) {
  if (!before) return <span className="delta flat">{now ? 'New this period' : 'No change'}</span>;
  const pct = Math.round(((now - before) / before) * 100);
  const dir = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  return <span className={`delta ${dir}`} title={suffix}><span aria-hidden>{dir === 'up' ? '▲' : dir === 'down' ? '▼' : '•'}</span>{Math.abs(pct)}% <span className="delta-sub">{suffix}</span></span>;
}

/**
 * Counts a figure up from zero once, keeping what is around the number ("₹3.2Cr", "15%", "1,240").
 * Screen readers and people who prefer reduced motion get the final value straight away.
 */
export function CountUp({ text, ms = 900 }: { text: string; ms?: number }) {
  const m = /^(.*?)(\d[\d,]*(?:\.\d+)?)(.*)$/.exec(text);
  const target = m ? Number(m[2]!.replace(/,/g, '')) : NaN;
  const decimals = m && m[2]!.includes('.') ? m[2]!.split('.')[1]!.length : 0;
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (!m || !Number.isFinite(target) || target === 0) { setShown(text); return; }
    if (typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(text); return; }
    const fmt = (n: number) => `${m[1]}${n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: m[2]!.includes(',') })}${m[3]}`;
    let raf = 0; const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms); const eased = 1 - Math.pow(1 - t, 3);
      setShown(t < 1 ? fmt(target * eased) : text);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // Only re-run when the figure itself changes.
  }, [text]);
  return <><span aria-hidden>{shown}</span><span className="sr-only">{text}</span></>;
}

export function Metric({ label, icon, value, sub, children, href, tone, ratio }: { ratio?: number; label: string; icon: IconName; value: ReactNode; sub?: ReactNode; children?: ReactNode; href: string; tone?: 'alert' }) {
  return (
    <Link className={`metric${tone ? ` ${tone}` : ''}`} href={href}>
      <span className="metric-top"><span className="metric-label">{label}</span><span className="metric-icon"><Icon name={icon} size={16} /></span></span>
      <span className="metric-row"><span className="metric-value">{typeof value === 'string' || typeof value === 'number' ? <CountUp text={String(value)} /> : value}</span>{children}
        {ratio !== undefined && <svg className="progress-ring" viewBox="0 0 40 40" aria-hidden="true">
          <circle cx="20" cy="20" r="16" stroke="var(--wash)" />
          <circle cx="20" cy="20" r="16" pathLength="100" stroke="var(--spot)" strokeDasharray={String(ratio * 100) + ' 100'} />
        </svg>}
      </span>
      <span className="metric-sub">{sub}</span>
    </Link>
  );
}

/** Columns over time (weeks), with the latest one highlighted and a readable axis. */
export function ColumnChart({ data, label }: { data: { key: string; label: string; value: number }[]; label: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const nice = niceMax(max);
  return (
    <figure className="cols" aria-label={label}>
      <div className="cols-grid" aria-hidden>{[1, 0.5, 0].map((f) => <span key={f}><i>{Math.round(nice * f).toLocaleString('en-IN')}</i></span>)}</div>
      <div className="cols-bars">
        {data.map((d, i) => (
          <div tabIndex={0} role="img" aria-label={d.label + ", " + d.value} data-reading={d.label + " · " + d.value} key={d.key} className={`col${i === data.length - 1 ? ' latest' : ''}`} title={`${d.label}: ${d.value.toLocaleString('en-IN')}`}>
            <span className="col-bar" style={{ height: `${(d.value / nice) * 100}%`, animationDelay: `${i * 25}ms` }}><b>{d.value || ''}</b></span>
            <span className="col-x">{d.label}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

/** Horizontal bars with a value on the right; good for stages, statuses and people. */
export function BarList({ rows, format = (v) => v.toLocaleString('en-IN'), color }: { rows: { key: string; label: ReactNode; value: number; note?: ReactNode; href?: string; tone?: string }[]; format?: (v: number) => string; color?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="barlist">
      {rows.map((r, i) => {
        const body = (
          <>
            <span className="bl-label">{r.label}</span>
            <span className="bl-track" aria-hidden><span className={`bl-fill${r.tone ? ` ${r.tone}` : ''}`} style={{ width: `${Math.max(2, (r.value / max) * 100)}%`, animationDelay: `${i * 40}ms`, ...(color ? { background: color } : {}) }} /></span>
            <span className="bl-val">{format(r.value)}{r.note && <small>{r.note}</small>}</span>
          </>
        );
        return <li key={r.key} data-hue={hue(r.key)}>{r.href ? <Link href={r.href}>{body}</Link> : body}</li>;
      })}
    </ul>
  );
}

/** A segmented bar that shows how a whole splits into parts, with a legend. */
export function SplitBar({ parts }: { parts: { key: string; label: string; value: number; color: string }[] }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return (
    <div className="split">
      <div className="split-bar" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
        {parts.filter((p) => p.value > 0).map((p) => <span key={p.key} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} title={`${p.label}: ${p.value}`} />)}
      </div>
      <ul className="split-legend">
        {parts.map((p) => (
          <li key={p.key}><i style={{ background: p.color }} /><span>{p.label}</span><b>{p.value.toLocaleString('en-IN')}</b><small>{Math.round((p.value / total) * 100)}%</small></li>
        ))}
      </ul>
    </div>
  );
}

function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** Short Indian-style money: ₹4.2L, ₹1.3Cr. */
export function shortMoney(v: number) {
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(v >= 1e8 ? 0 : 1)}Cr`;
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(v >= 1e6 ? 0 : 1)}L`;
  if (v >= 1e3) return `₹${(v / 1e3).toFixed(0)}K`;
  return `₹${Math.round(v)}`;
}
