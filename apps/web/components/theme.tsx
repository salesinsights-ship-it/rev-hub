'use client';
// Light and dark theme. The choice is kept in this browser (localStorage "crm.theme"); with no choice yet the
// computer's own setting is used. THEME_SCRIPT runs in <head> before the page paints, so there is no flash.
import { useEffect, useState } from 'react';
import { IconButton } from './ui';

export type Theme = 'light' | 'dark';
const KEY = 'crm.theme';

export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('${KEY}');if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.setAttribute('data-theme',t)}catch(e){document.documentElement.setAttribute('data-theme','light')}})();`;

type Preference = Theme | 'system';

export function ThemeToggle({ className }: { className?: string }) {
  const [choice, setChoice] = useState<Preference>();
  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      setChoice(saved === 'light' || saved === 'dark' ? saved : 'system');
    } catch { setChoice('system'); }
  }, []);
  useEffect(() => {
    if (!choice) return;
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { document.documentElement.dataset.theme = choice === 'system' ? media.matches ? 'dark' : 'light' : choice; };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [choice]);
  if (!choice) return <span style={{ width: 32 }} />;
  const next = choice === 'system' ? 'dark' : choice === 'dark' ? 'light' : 'system';
  return <IconButton className={className} icon={choice === 'system' ? 'grid' : choice === 'dark' ? 'moon' : 'sun'}
    label={`Theme: ${choice}. Switch to ${next} mode`} onClick={() => {
      setChoice(next);
      try { localStorage.setItem(KEY, next); } catch { /* current session only */ }
    }} />;
}
