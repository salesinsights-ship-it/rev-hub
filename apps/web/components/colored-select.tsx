'use client';
import { useId, useLayoutEffect, useRef, useState, type ComponentPropsWithRef } from 'react';
import { hue } from '@/lib/hue';
import { Icon } from './icons';

type Choice = { index: number; text: string; disabled: boolean; group: string };

// Keep the form control for validation, mobile fallback, FormData and existing change handlers.
// A top-layer popover keeps the picker inside the current modal's focus boundary.
export function ColoredSelect({ ref, onKeyDown, onMouseDown, ...props }: ComponentPropsWithRef<'select'>) {
  const control = useRef<HTMLSelectElement | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  const [options, setOptions] = useState<Choice[]>([]);
  const [term, setTerm] = useState('');
  const [active, setActive] = useState(-1);
  const visible = options.filter(o => o.text.toLowerCase().includes(term.trim().toLowerCase()));
  const searchable = options.length >= 7;
  const open = options.length > 0;

  useLayoutEffect(() => {
    const el = control.current!;
    const paint = () => {
      for (const o of el.options) {
        if (o.dataset.hue !== hue(o.label)) o.dataset.hue = hue(o.label);
      }
      el.dataset.hue = el.value ? hue(el.selectedOptions[0]?.label ?? '') : 'slate';
    };
    paint();
    el.addEventListener('change', paint);
    return () => el.removeEventListener('change', paint);
  });
  useLayoutEffect(() => {
    if (!open) return;
    const el = control.current!;
    const box = popup.current!;
    const position = () => {
      const b = el.getBoundingClientRect();
      const width = Math.min(innerWidth - 16, Math.max(b.width, 244));
      const above = innerHeight - b.bottom < 285 && b.top > innerHeight - b.bottom;
      Object.assign(box.style, { width: width + 'px', left: Math.max(8, Math.min(innerWidth - width - 8, b.left)) + 'px',
        top: above ? 'auto' : b.bottom + 5 + 'px', bottom: above ? innerHeight - b.top + 5 + 'px' : 'auto',
        maxHeight: Math.min(344, (above ? b.top : innerHeight - b.bottom) - 14) + 'px' });
    };
    position();
    box.showPopover();
    (box.querySelector('input') ?? box).focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !box.contains(event.target) && event.target !== el) {
        box.hidePopover();
        setOptions([]);
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    const closed = () => { if (!box.matches(':popover-open')) setOptions([]); };
    const scroll = (e: Event) => { if (!box.contains(e.target as Node)) position(); };
    box.addEventListener('toggle', closed);
    window.addEventListener('resize', position);
    document.addEventListener('scroll', scroll, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      box.removeEventListener('toggle', closed);
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', scroll, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const option = document.getElementById(id + '-' + active);
    const list = option?.parentElement;
    if (!list || !option) return;
    const row = option.getBoundingClientRect();
    const clip = list.getBoundingClientRect();
    if (row.top < clip.top) list.scrollTop += row.top - clip.top;
    else if (row.bottom > clip.bottom) list.scrollTop += row.bottom - clip.bottom;
  }, [open, active, term]);

  function show(el: HTMLSelectElement) {
    if (props.onBlur || el.multiple || !el.options.length || !('showPopover' in HTMLElement.prototype)) return false;
    setTerm('');
    setActive(el.selectedIndex);
    setOptions(Array.from(el.options, o => ({ index: o.index, text: o.label, disabled: o.disabled || !!o.closest('optgroup:disabled'), group: o.closest('optgroup')?.label ?? '' })));
    return true;
  }
  function close(index?: number) {
    const el = control.current!;
    popup.current?.hidePopover();
    setOptions([]);
    el.focus({ preventScroll: true });
    if (index === undefined || index === el.selectedIndex || !el.options[index]) return;
    el.selectedIndex = index;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const el = control.current;
  const label = props['aria-label'] || el?.labels?.[0]?.querySelector('span')?.textContent || props.name || 'Options';
  const current = visible.find(o => o.index === active && !o.disabled);
  const descendant = current ? id + '-' + active : undefined;
  return <>
    <select {...props} ref={node => {
      control.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    }} data-choice="" aria-expanded={open} onMouseDown={e => {
      onMouseDown?.(e);
      if (open) { e.preventDefault(); close(); }
      else if (!e.defaultPrevented && e.button === 0 && show(e.currentTarget)) e.preventDefault();
    }} onKeyDown={e => {
      onKeyDown?.(e);
      if (!e.defaultPrevented && [' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key) && show(e.currentTarget)) e.preventDefault();
    }} />
    {open && <div ref={popup} className="choice-menu" popover="manual" tabIndex={-1}
      role={searchable ? 'presentation' : 'listbox'} aria-label={searchable ? undefined : label}
      aria-activedescendant={searchable ? undefined : descendant}
      onClick={e => { e.preventDefault(); e.stopPropagation(); }}
      onKeyDown={e => {
        e.stopPropagation();
        const enabled = visible.filter(o => !o.disabled);
        const i = enabled.findIndex(o => o.index === active);
        if (e.key === 'Tab') { close(); return; }
        if (e.key === 'Escape') close();
        else if (!searchable && (e.key === 'Home' || e.key === 'End')) setActive(enabled[e.key === 'Home' ? 0 : enabled.length - 1]?.index ?? -1);
        else if (e.key === 'Enter') { if (current) close(active); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const next = e.key === 'ArrowDown' ? i + 1 : i <= 0 ? enabled.length - 1 : i - 1;
          setActive(enabled[next % enabled.length]?.index ?? -1);
        } else if (!searchable && e.key.length === 1) {
          const match = enabled.find(o => o.text.toLowerCase().startsWith(e.key.toLowerCase()));
          if (match) setActive(match.index);
        } else return;
        e.preventDefault();
      }}>
      {searchable && <input className="input" role="combobox" aria-expanded="true" aria-controls={id}
        aria-label={'Search ' + label} placeholder="Search options…" autoComplete="off" aria-activedescendant={descendant}
        value={term} onChange={e => {
          const q = e.target.value;
          setTerm(q);
          setActive(options.find(o => !o.disabled && o.text.toLowerCase().includes(q.trim().toLowerCase()))?.index ?? -1);
        }} />}
      <div className="choice-list" role={searchable ? 'listbox' : 'presentation'} id={id} aria-label={searchable ? label : undefined}>
        {!visible.length && <p role="status">No matches. Try a shorter search.</p>}
        {visible.map(o => <div key={o.index} role="option" id={id + '-' + o.index} data-hue={hue(o.text)}
          aria-selected={el?.selectedIndex === o.index} aria-disabled={o.disabled} data-active={active === o.index}
          onMouseDown={e => e.preventDefault()} onClick={() => { if (!o.disabled) close(o.index); }}>
          <span>{o.group && <small>{o.group} · </small>}{o.text || 'Clear selection'}</span>
          {el?.selectedIndex === o.index && <Icon name="check" size={16} />}
        </div>)}
      </div>
    </div>}
  </>;
}
