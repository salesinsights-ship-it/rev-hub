'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CommandPalette, ShortcutHelp, useShortcuts } from '@/components/command-palette';
import { Icon, type IconName } from '@/components/icons';
import { ThemeToggle } from '@/components/theme';
import { FeedbackProvider, IconButton, Kbd } from '@/components/ui';
import { authClient } from '@/lib/auth-client';

type Item = [href: string, label: string, icon: IconName];
const WORK: Item[] = [['/', 'Home', 'home'], ['/tasks', 'Tasks', 'tasks']];
const SCHOOLS: Item[] = [['/records/school-branches', 'School branches', 'branch'], ['/records/school-groups', 'School groups', 'group']];
const RECORDS: Item[] = [
  ['/records/contacts', 'Contacts', 'contact'], ...SCHOOLS,
  ['/records/leads', 'Leads', 'lead'], ['/deals/board', 'Deals', 'deal'], ['/deals/forecast', 'Forecast', 'pipeline'],
];
const CREATE: Item[] = [
  ['/records/leads?new=1', 'New lead', 'lead'], ['/records/contacts?new=1', 'New contact', 'contact'],
  ['/records/deals?new=1', 'New deal', 'deal'], ['/records/school-branches?new=1', 'New school branch', 'branch'], ['/tasks?new=1', 'New task', 'tasks'],
];
const SETTINGS: Item[] = [
  ['/settings/users', 'Users and teams', 'users'], ['/settings/pipelines', 'Pipelines', 'pipeline'], ['/settings/fields', 'Custom fields', 'table'],
  ['/settings/integrations', 'Custom integrations', 'link'], ['/settings/email', 'Email sending', 'mail'], ['/settings/hygiene', 'Database & hygiene', 'shield'],
];
// Arrive in later stages; listed so people see where things will be.
const LATER: [string, IconName][] = [['Segments', 'pipeline']];

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

/** A button that opens a small list of links under it. Closes on a click outside, Escape, or moving to another page. */
function Menu({ label, icon, active, align = 'start', className, children, trigger }: {
  label: string; icon?: IconName; active?: boolean; align?: 'start' | 'end'; className?: string; children: ReactNode; trigger?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const path = usePathname();
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className={`dd${open ? ' open' : ''}`} ref={ref}>
      <button type="button" className={className ?? 'app-tab'} aria-haspopup="true" aria-label={trigger ? label : undefined} aria-expanded={open} aria-current={active ? 'page' : undefined} onClick={() => setOpen(!open)}>
        {trigger ?? <>{icon && <Icon name={icon} size={16} />}<span>{label}</span><Icon name="chevronDown" size={14} className="caret" /></>}
      </button>
      {open && <div className={`menu-pop menu-${align}`} role="menu" onClick={(e) => { if ((e.target as HTMLElement).closest('a')) setOpen(false); }}>{children}</div>}
    </div>
  );
}

/**
 * The app frame, in Suraasa's style: a navy bar across the top with the main tabs, search, a "Create" menu and the
 * person's menu. Below 1100px wide the tabs fold into a menu that slides in from the left.
 */
export function AppShell({ isAdmin, name, role, canImport, children }: { isAdmin: boolean; name: string; role: string | null; canImport: boolean; children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [navOpen, setNavOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => { setNavOpen(false); }, [path]);
  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);
  useEffect(() => { document.body.classList.toggle('no-scroll', navOpen); }, [navOpen]);
  useShortcuts({ openPalette: () => setPalette(true), openHelp: () => setHelp(true) });

  const active = (href: string) => (href === '/' ? path === '/' : href === '/deals/board' ? path.startsWith('/deals/board') || path.startsWith('/records/deals') : path.startsWith(href.split('?')[0]!));
  const signOut = async () => { await authClient.signOut(); router.replace('/sign-in'); };

  const tab = ([href, label, icon]: Item) => (
    <Link key={href} href={href} className="app-tab" aria-current={active(href) ? 'page' : undefined}><Icon name={icon} size={16} /><span>{label}</span></Link>
  );
  const item = ([href, label, icon]: Item) => (
    <Link key={href} href={href} className="menu-item" role="menuitem" aria-current={active(href) ? 'page' : undefined}><Icon name={icon} size={16} /><span>{label}</span></Link>
  );
  const link = ([href, label, icon]: Item) => (
    <Link key={href} href={href} className="nav-link" aria-current={active(href) ? 'page' : undefined}><Icon name={icon} size={18} /><span>{label}</span></Link>
  );
  const tools: Item[] = [
    ['/deals/forecast', 'Forecast', 'pipeline'], ...(canImport ? [['/import', 'Import', 'upload'] as Item] : []),
    ['/email/sent', 'Sent emails', 'mail'], ['/email/templates', 'Email templates', 'edit'],
  ];
  const moreActive = tools.some(([h]) => active(h)) || SETTINGS.some(([h]) => active(h));

  return (
    <FeedbackProvider>
      <a className="skip-link" href="#main">Skip to content</a>
      <div className={`shell${navOpen ? ' nav-open' : ''}`}>
        <header className="appbar">
          <div className="appbar-inner">
            <IconButton className="appbar-menu" icon="menu" label="Open menu" aria-expanded={navOpen} onClick={() => setNavOpen(true)} />
            <Link href="/" className="brand appbar-brand" aria-label="Rev Hub home">
              <img className="brand-mark" src="/icon.png" alt="" width={30} height={30} />
              <span className="brand-name"><b>Rev Hub</b><small>by <em>Suraasa</em></small></span>
            </Link>

            <nav className="app-tabs" aria-label="Main">
              {WORK.map(tab)}
              {tab(['/records/contacts', 'Contacts', 'contact'])}
              <Menu label="Schools" icon="branch" active={SCHOOLS.some(([h]) => active(h))}>{SCHOOLS.map(item)}</Menu>
              {tab(['/records/leads', 'Leads', 'lead'])}
              {tab(['/deals/board', 'Deals', 'deal'])}
              {tab(['/reports', 'Reports', 'board'])}
              <Menu label="More" active={moreActive}>
                <div className="menu-label">Tools</div>
                {tools.map(item)}
                {LATER.map(([l, icon]) => <span key={l} className="menu-item soon"><Icon name={icon} size={16} /><span>{l}</span><span className="nav-meta">Soon</span></span>)}
                {isAdmin && <><div className="menu-label">Settings</div>{SETTINGS.map(item)}</>}
              </Menu>
            </nav>

            <span className="appbar-spacer" />
            <button type="button" className="search-trigger" onClick={() => setPalette(true)} aria-label="Search records (Ctrl+K)">
              <Icon name="search" /><span>Search or jump to…</span><Kbd>Ctrl K</Kbd>
            </button>
            <Menu label="Create" align="end" className="btn btn-accent appbar-create" trigger={<><Icon name="plus" /><span>Create</span></>}>
              {CREATE.map(item)}
            </Menu>
            <ThemeToggle className="appbar-icon" />
            <Menu label="Your account" align="end" className="avatar-btn" trigger={<span className="avatar" aria-hidden>{initials(name)}</span>}>
              <div className="menu-who"><strong>{name}</strong><small>{role ?? 'No role yet'}</small></div>
              {item(['/change-password', 'Change password', 'key'])}
              <button type="button" className="menu-item" role="menuitem" onClick={() => setHelp(true)}><Icon name="keyboard" size={16} /><span>Keyboard shortcuts</span></button>
              <button type="button" className="menu-item" role="menuitem" onClick={signOut}><Icon name="logout" size={16} /><span>Sign out</span></button>
            </Menu>
          </div>
        </header>

        {/* Narrow screens: every page in one list that slides in from the left. */}
        <nav className="sidebar" aria-label="Menu" aria-hidden={!navOpen || undefined}>
          <div className="brand">
            <img className="brand-mark" src="/icon.png" alt="" width={28} height={28} />
            <span className="brand-name"><b>Rev Hub</b><small>by <em>Suraasa</em></small></span>
            <IconButton className="sidebar-close" icon="x" label="Close menu" onClick={() => setNavOpen(false)} />
          </div>
          {WORK.map(link)}
          <div className="nav-label">Records</div>
          {RECORDS.map(link)}
          {canImport && link(['/import', 'Import', 'upload'])}
          {link(['/reports', 'Reports', 'board'])}
          {link(['/email/sent', 'Sent emails', 'mail'])}
          {link(['/email/templates', 'Email templates', 'edit'])}
          {LATER.map(([l, icon]) => <span key={l} className="nav-link soon"><Icon name={icon} size={18} /><span>{l}</span><span className="nav-meta">Soon</span></span>)}
          {isAdmin && <><div className="nav-label">Settings</div>{SETTINGS.map(link)}</>}
          <div className="sidebar-foot">
            <div className="user-chip">
              <span className="avatar" aria-hidden>{initials(name)}</span>
              <span className="who"><span>{name}</span><small>{role ?? 'No role yet'}</small></span>
            </div>
            {link(['/change-password', 'Change password', 'key'])}
            <button type="button" className="nav-link nav-button" onClick={signOut}><Icon name="logout" size={18} /><span>Sign out</span></button>
          </div>
        </nav>
        {navOpen && <button type="button" className="nav-scrim" onClick={() => setNavOpen(false)} aria-label="Close menu" />}

        <main id="main" className="main" tabIndex={-1}>{children}</main>
      </div>
      {palette && <CommandPalette onClose={() => setPalette(false)} isAdmin={isAdmin} />}
      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
    </FeedbackProvider>
  );
}
