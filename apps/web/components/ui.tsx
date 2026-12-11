'use client';
// Shared building blocks for every screen: buttons, badges, page headers, dialogs, toasts,
// confirmations, empty and loading states. Styles live in app/globals.css under "Components".
import { AnimatePresence, motion } from 'framer-motion';
import Link from 'next/link';
import {
  createContext, useCallback, useContext, useEffect, useId, useRef, useState,
  type ButtonHTMLAttributes, type ReactNode,
} from 'react';
import { Icon, type IconName } from './icons';
import { SURAASA_EASE, SURAASA_SPRING } from './motion';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md';
const cls = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export const btnClass = (variant: Variant = 'secondary', size: Size = 'md', extra?: string) => cls('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', extra);

export function Button({ variant = 'secondary', size = 'md', icon, loading, children, className, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; icon?: IconName; loading?: boolean }) {
  return (
    <button {...rest} className={btnClass(variant, size, className)} disabled={rest.disabled || loading} aria-busy={loading || undefined}>
      {loading ? <span className="spinner" aria-hidden /> : icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}

export function ButtonLink({ href, variant = 'secondary', size = 'md', icon, children, download, className }:
  { href: string; variant?: Variant; size?: Size; icon?: IconName; children: ReactNode; download?: boolean; className?: string }) {
  if (download) return <a className={btnClass(variant, size, className)} href={href} download>{icon && <Icon name={icon} />}{children}</a>;
  return <Link className={btnClass(variant, size, className)} href={href}>{icon && <Icon name={icon} />}{children}</Link>;
}

export function IconButton({ icon, label, size = 'md', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; size?: Size }) {
  return <button type="button" {...rest} className={cls('icon-btn', size === 'sm' && 'icon-btn-sm', rest.className)} aria-label={label} title={label}><Icon name={icon} /></button>;
}

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'brand';
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/** Colour for a lead status, contact disposition, or deal stage state. */
export const toneFor = (v: string | null | undefined): Tone =>
  ({
    new: 'info', attempting: 'warning', connected: 'info', qualified: 'success', disqualified: 'danger',
    New: 'info', Open: 'info', 'In progress': 'warning', Connected: 'info', Qualified: 'success', Disqualified: 'danger', 'Do not contact': 'danger',
    won: 'success', lost: 'danger', active: 'success', invited: 'warning', deactivated: 'neutral', high: 'danger',
    Customer: 'success', Opportunity: 'info', 'Sales qualified': 'info', 'Marketing qualified': 'brand',
  } as Record<string, Tone>)[v ?? ''] ?? 'neutral';

export function PageHeader({ title, description, actions, back }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {back && <Link className="back-link" href={back.href}><Icon name="chevronLeft" size={14} />{back.label}</Link>}
        <h1>{title}</h1>
        {description && <p className="page-description">{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Card({ title, actions, children, className, flush, label }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; flush?: boolean; label?: string }) {
  return (
    <section className={cls('card', flush && 'card-flush', className)} aria-label={label ?? (typeof title === 'string' ? title : undefined)}>
      {(title || actions) && <div className="card-head">{title && <h2>{title}</h2>}{actions}</div>}
      {children}
    </section>
  );
}

export function EmptyState({ icon = 'info', title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name={icon} size={20} /></span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Alert({ tone = 'danger', children, onRetry }: { tone?: 'danger' | 'info' | 'success' | 'warning'; children: ReactNode; onRetry?: () => void }) {
  return (
    <div className={`alert alert-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={tone === 'success' ? 'check' : tone === 'info' ? 'info' : 'alert'} />
      <span>{children}</span>
      {onRetry && <button type="button" className="link-btn" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Skeleton({ width = '100%', height = 14 }: { width?: number | string; height?: number }) {
  return <span className="skeleton" style={{ width, height }} aria-hidden />;
}

export function SkeletonRows({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r} aria-hidden>{Array.from({ length: cols }, (_, c) => <td key={c}><Skeleton width={c === 0 ? '70%' : `${40 + ((r * 7 + c * 13) % 45)}%`} /></td>)}</tr>
      ))}
    </>
  );
}

export function Kbd({ children }: { children: ReactNode }) { return <kbd className="kbd">{children}</kbd>; }

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible dialog: traps focus, closes on Escape or a click outside, and gives focus back when it closes.
 * `side` shows it as a panel on the right (for forms); otherwise it is centred.
 */
export function Dialog({ title, description, onClose, children, side, wide }: { title: string; description?: ReactNode; onClose: () => void; children: ReactNode; side?: boolean; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const titleId = useId();
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    (el.querySelector<HTMLElement>('[autofocus], input:not([type=hidden]), select, textarea') ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeRef.current(); }
      if (e.key !== 'Tab') return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    el.addEventListener('keydown', onKey);
    document.body.classList.add('no-scroll');
    return () => { el.removeEventListener('keydown', onKey); document.body.classList.remove('no-scroll'); before?.focus?.(); };
  }, []);
  return (
    <motion.div
      className={cls('overlay', side && 'overlay-side')}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.14 }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.div
        ref={ref}
        className={cls('dialog', side && 'dialog-side', wide && 'dialog-wide')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        initial={side ? { x: 28, opacity: 0.7 } : { y: 10, scale: 0.98, opacity: 0 }}
        animate={side ? { x: 0, opacity: 1 } : { y: 0, scale: 1, opacity: 1 }}
        transition={SURAASA_SPRING}
      >
        <div className="dialog-head">
          <div><h2 id={titleId}>{title}</h2>{description && <p className="page-description">{description}</p>}</div>
          <IconButton icon="x" label="Close" onClick={onClose} />
        </div>
        <div className="dialog-body">{children}</div>
      </motion.div>
    </motion.div>
  );
}

// ---------------------------------------------------------------------------
// Toasts and confirmations, shared through one provider in the app layout.
// ---------------------------------------------------------------------------
interface Toast { id: number; tone: 'success' | 'danger' | 'warning' | 'info'; text: string }
interface ConfirmAsk { title: string; body?: ReactNode; confirm: string; danger?: boolean; resolve: (ok: boolean) => void }
interface Feedback { toast: (text: string, tone?: Toast['tone']) => void; confirm: (o: Omit<ConfirmAsk, 'resolve'>) => Promise<boolean> }
const Ctx = createContext<Feedback>({ toast: () => {}, confirm: async () => false });

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const toast = useCallback((text: string, tone: Toast['tone'] = 'success') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'danger' ? 7000 : 4000);
  }, []);
  const confirm = useCallback((o: Omit<ConfirmAsk, 'resolve'>) => new Promise<boolean>((resolve) => setAsk({ ...o, resolve })), []);
  const close = (ok: boolean) => { ask?.resolve(ok); setAsk(null); };
  return (
    <Ctx.Provider value={{ toast, confirm }}>
      {children}
      <div className="toasts" aria-live="polite" aria-atomic="false">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.18, ease: SURAASA_EASE }}
              className={`toast toast-${t.tone}`}
              role={t.tone === 'danger' ? 'alert' : 'status'}
            >
              <Icon name={t.tone === 'danger' || t.tone === 'warning' ? 'alert' : t.tone === 'info' ? 'info' : 'check'} />
              <span>{t.text}</span>
              <IconButton icon="x" size="sm" label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))} />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      {ask && (
        <Dialog title={ask.title} onClose={() => close(false)}>
          {ask.body && <div className="confirm-body">{ask.body}</div>}
          <div className="form-actions">
            <Button variant={ask.danger ? 'danger' : 'primary'} onClick={() => close(true)} autoFocus>{ask.confirm}</Button>
            <Button onClick={() => close(false)}>Cancel</Button>
          </div>
        </Dialog>
      )}
    </Ctx.Provider>
  );
}

export const useFeedback = () => useContext(Ctx);
