'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { CommandPalette, ShortcutHelp, useShortcuts } from '@/components/command-palette';
import { Icon, type IconName } from '@/components/icons';
import { FeedbackProvider, IconButton, Kbd } from '@/components/ui';
import { authClient } from '@/lib/auth-client';

type Item = [href: string, label: string, icon: IconName];
const WORK: Item[] = [['/', 'Home', 'home'], ['/tasks', 'Tasks', 'tasks']];
const RECORDS: Item[] = [
  ['/records/contacts', 'Contacts', 'contact'], ['/records/school-branches', 'School branches', 'branch'], ['/records/school-groups', 'School groups', 'group'],
  ['/records/leads', 'Leads', 'lead'], ['/deals/board', 'Deals', 'deal'],
];
// Arrive in later stages; listed so people see where things will be.
const LATER: [string, IconName][] = [['Segments', 'pipeline']];

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

/** The app frame: sidebar, top bar with search, command palette, keyboard shortcuts, toasts. */
export function AppShell({ isAdmin, name, role, canImport, children }: { isAdmin: boolean; name: string; role: string | null; canImport: boolean; children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => { try { setCollapsed(localStorage.getItem('crm.sidebar') === 'collapsed'); } catch { /* storage off */ } }, []);
  useEffect(() => { setNavOpen(false); }, [path]);
  const toggleCollapsed = () => setCollapsed((c) => { try { localStorage.setItem('crm.sidebar', c ? 'open' : 'collapsed'); } catch { /* storage off */ } return !c; });
  useShortcuts({ openPalette: () => setPalette(true), openHelp: () => setHelp(true) });

  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href) || (href === '/deals/board' && path.startsWith('/records/deals')));
  const link = ([href, label, icon]: Item) => (
    <Link key={href} href={href} className="nav-link" aria-current={active(href) ? 'page' : undefined} title={collapsed ? label : undefined}>
      <Icon name={icon} size={18} /><span>{label}</span>
    </Link>
  );

  return (
    <FeedbackProvider>
      <a className="skip-link" href="#main">Skip to content</a>
      <div className={`shell${collapsed ? ' collapsed' : ''}${navOpen ? ' nav-open' : ''}`}>
        <nav className="sidebar" aria-label="Main">
          <div className="brand"><span className="brand-mark" aria-hidden>S</span><span>Suraasa CRM</span></div>
          {WORK.map(link)}
          <div className="nav-label">Records</div>
          {RECORDS.map(link)}
          {canImport && link(['/import', 'Import', 'upload'])}
          {link(['/reports', 'Reports', 'board'])}
          {LATER.map(([l, icon]) => <span key={l} className="nav-link soon" title={`${l}: coming in a later stage`}><Icon name={icon} size={18} /><span>{l}</span><span className="nav-meta">Soon</span></span>)}
          {isAdmin && <div className="nav-label">Settings</div>}
          {isAdmin && link(['/settings/users', 'Users and teams', 'users'])}
          {isAdmin && link(['/settings/pipelines', 'Pipelines', 'pipeline'])}
          {isAdmin && link(['/settings/fields', 'Custom fields', 'table'])}
          <div className="sidebar-foot">
            <div className="user-chip" title={collapsed ? name : undefined}>
              <span className="avatar" aria-hidden>{initials(name)}</span>
              <span className="who"><span>{name}</span><small>{role ?? 'No role yet'}</small></span>
            </div>
            <Link href="/change-password" className="nav-link"><Icon name="key" size={18} /><span>Change password</span></Link>
            <button type="button" className="nav-link nav-button" onClick={async () => { await authClient.signOut(); router.replace('/sign-in'); }}>
              <Icon name="logout" size={18} /><span>Sign out</span>
            </button>
          </div>
        </nav>
        {navOpen && <div className="nav-scrim" onClick={() => setNavOpen(false)} aria-hidden />}

        <div className="workspace">
          <div className="topbar">
            <IconButton className="mobile-only" icon="menu" label="Open menu" onClick={() => setNavOpen(true)} />
            <IconButton className="desktop-only" icon="sidebar" label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleCollapsed} />
            <button type="button" className="search-trigger" onClick={() => setPalette(true)} aria-label="Search records (Ctrl+K)">
              <Icon name="search" /><span>Search or jump to…</span><Kbd>Ctrl K</Kbd>
            </button>
            <span className="topbar-spacer" />
            <IconButton className="desktop-only" icon="keyboard" label="Keyboard shortcuts (?)" onClick={() => setHelp(true)} />
          </div>
          <main id="main" className="main" tabIndex={-1}>{children}</main>
        </div>
      </div>
      {palette && <CommandPalette onClose={() => setPalette(false)} isAdmin={isAdmin} />}
      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
    </FeedbackProvider>
  );
}
