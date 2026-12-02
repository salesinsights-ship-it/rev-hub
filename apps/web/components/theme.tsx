'use client';
// Light and dark theme. The choice is kept in this browser (localStorage "crm.theme"); with no choice yet the
// computer's own setting is used. THEME_SCRIPT runs in <head> before the page paints, so there is no flash.
import { useEffect, useState } from 'react';
import { IconButton } from './ui';

export type Theme = 'light' | 'dark';
const KEY = 'crm.theme';

export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('${KEY}');if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.setAttribute('data-theme',t)}catch(e){document.documentElement.setAttribute('data-theme','light')}})();`;

const current = (): Theme => (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');

export function useTheme() {
  const [theme, setTheme] = useState<Theme>('light');
  useEffect(() => { setTheme(current()); }, []);
  const set = (t: Theme) => {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem(KEY, t); } catch { /* storage off: the choice lasts for this page only */ }
    setTheme(t);
  };
  return { theme, setTheme: set, toggle: () => set(current() === 'dark' ? 'light' : 'dark') };
}

/** Sun/moon button: shows what you will switch to. */
export function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggle } = useTheme();
  const toDark = theme !== 'dark';
  return <IconButton className={className} icon={toDark ? 'moon' : 'sun'} label={toDark ? 'Switch to dark mode' : 'Switch to light mode'} onClick={toggle} />;
}
