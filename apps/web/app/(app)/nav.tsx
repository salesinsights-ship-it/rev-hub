'use client';
import { hue } from '@/lib/hue';
import { Mark } from '@/components/identity';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CommandPalette, ShortcutHelp, useShortcuts } from '@/components/command-palette';
import { Icon, type IconName } from '@/components/icons';
import { Notifications } from '@/components/notifications';
import { ThemeToggle } from '@/components/theme';
import { FeedbackProvider, IconButton, Kbd } from '@/components/ui';
import { authClient } from '@/lib/auth-client';

type Item = [href: string, label: string, icon: IconName];
interface Group { id: string; label: string; items: Item[]; collapsible?: boolean }

const CREATE: Item[] = [
  ['/records/leads?new=1', 'New lead', 'lead'], ['/records/contacts?new=1', 'New contact', 'contact'],
  ['/records/deals?new=1', 'New deal', 'deal'], ['/records/school-branches?new=1', 'New school branch', 'branch'], ['/tasks?new=1', 'New task', 'tasks'],
];
const SETTINGS: Item[] = [
  ['/settings/users', 'Users and teams', 'users'], ['/settings/pipelines', 'Pipelines', 'pipeline'], ['/settings/fields', 'Custom fields', 'table'],
  ['/settings/integrations', 'Integrations', 'link'], ['/settings/email', 'Email sending', 'mail'], ['/settings/hygiene', 'Database & hygiene', 'shield'],
];
// Arrive in later stages; listed so people see where things will be.
const LATER: [string, IconName][] = [['Segments', 'pipeline']];

const TITLES: [string, string][] = [
  ['/tasks', 'Tasks'], ['/deals/board', 'Deal board'], ['/deals/forecast', 'Forecast'], ['/records/contacts', 'Contacts'],
  ['/records/school-branches', 'School branches'], ['/records/school-groups', 'School groups'], ['/records/leads', 'Leads'],
  ['/records/deals', 'Deals'], ['/reports', 'Reports'], ['/data-quality', 'Data quality'], ['/import', 'Import'], ['/email/sent', 'Sent emails'],
  ['/email/templates', 'Email templates'], ['/email/send', 'Send email'], ['/change-password', 'Change password'],
  ...SETTINGS.map(([h, l]) => [h, l] as [string, string]),
];
const SECTION: [string, string][] = [['/records', 'CRM'], ['/deals', 'CRM'], ['/tasks', 'Workspace'], ['/reports', 'Insights'], ['/data-quality', 'Insights'], ['/email', 'Outreach'], ['/import', 'Outreach'], ['/settings', 'Settings']];
const pageTitle = (path: string) => (path === '/' ? 'Home' : TITLES.find(([h]) => path.startsWith(h))?.[1] ?? 'Rev Hub');
const sectionOf = (path: string) => (path === '/' ? 'Workspace' : SECTION.find(([h]) => path.startsWith(h))?.[1] ?? 'Rev Hub');
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

/** A button that opens a small list under it. Closes on a click outside, Escape, or moving to another page. */
function Menu({ label, align = 'start', className, children, trigger }: { label: string; align?: 'start' | 'end'; className?: string; children: ReactNode; trigger: ReactNode }) {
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
      <button type="button" className={className} aria-haspopup="true" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>{trigger}</button>
      {open && <div className={`menu-pop menu-${align}`} role="menu" onClick={(e) => { if ((e.target as HTMLElement).closest('a,button')) setOpen(false); }}>{children}</div>}
    </div>
  );
}

const readSet = (key: string): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(key) ?? '[]') as string[]); } catch { return new Set(); } };

/**
 * The app frame in Suraasa's style: a navy sidebar (groups that fold, an icon rail with tooltips when collapsed, a
 * slide-in drawer on narrow screens) and a slim top bar with where you are, search, Create and your account.
 */
export function AppShell({ isAdmin, name, role, canImport, children }: { isAdmin: boolean; name: string; role: string | null; canImport: boolean; children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set());
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => { setNavOpen(false); }, [path]);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem('crm.sidebar') === 'collapsed'); } catch { /* storage off */ }
    setClosedGroups(readSet('crm.nav.closed'));
  }, []);
  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);
  useEffect(() => { document.body.classList.toggle('no-scroll', navOpen); }, [navOpen]);
  useShortcuts({ openPalette: () => setPalette(true), openHelp: () => setHelp(true) });

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem('crm.sidebar', next ? 'collapsed' : 'expanded'); } catch { /* storage off */ }
  };
  const toggleGroup = (id: string) => {
    const next = new Set(closedGroups);
    if (next.has(id)) next.delete(id); else next.add(id);
    setClosedGroups(next);
    try { localStorage.setItem('crm.nav.closed', JSON.stringify([...next])); } catch { /* storage off */ }
  };

  const active = (href: string) => (href === '/' ? path === '/' : href === '/deals/board' ? path.startsWith('/deals/board') || path.startsWith('/records/deals') : path.startsWith(href.split('?')[0]!));
  const signOut = async () => { await authClient.signOut(); router.replace('/sign-in'); };

  const groups: Group[] = [
    { id: 'work', label: 'Workspace', items: [['/', 'Home', 'home'], ['/tasks', 'Tasks', 'tasks']] },
    { id: 'crm', label: 'CRM', items: [['/records/contacts', 'Contacts', 'contact'], ['/records/leads', 'Leads', 'lead'], ['/deals/board', 'Deals', 'deal'], ['/deals/forecast', 'Forecast', 'pipeline']] },
    { id: 'schools', label: 'Schools', collapsible: true, items: [['/records/school-branches', 'School branches', 'branch'], ['/records/school-groups', 'School groups', 'group']] },
    { id: 'insights', label: 'Insights', items: [['/reports', 'Reports', 'board'], ['/data-quality', 'Data quality', 'badge']] },
    { id: 'outreach', label: 'Outreach', collapsible: true, items: [['/email/sent', 'Sent emails', 'mail'], ['/email/templates', 'Email templates', 'edit'], ...(canImport ? [['/import', 'Import', 'upload'] as Item] : [])] },
    ...(isAdmin ? [{ id: 'settings', label: 'Settings', collapsible: true, items: SETTINGS }] : []),
  ];

  const link = ([href, label, icon]: Item) => (
    <Link key={href} href={href} className="nav-link" data-hue={hue(label)} aria-current={active(href) ? 'page' : undefined} data-tip={label}>
      <Icon name={icon} size={18} /><span className="nav-text">{label}</span>
    </Link>
  );
  const menuItem = ([href, label, icon]: Item) => (
    <Link key={href} href={href} className="menu-item" role="menuitem"><Icon name={icon} size={16} /><span>{label}</span></Link>
  );

  return (
    <FeedbackProvider>
      <a className="skip-link" href="#main">Skip to content</a>
      <div className={`shell${navOpen ? ' nav-open' : ''}${collapsed ? ' collapsed' : ''}`}>
        <nav className="sidebar" aria-label="Main">
          <div className="side-brand">
            <Link href="/" className="brand brand-link" aria-label="Rev Hub home" data-tip="Rev Hub by Suraasa">
              <Mark />
              <span className="brand-name"><b>Rev Hub</b><small>by <em>Suraasa</em></small></span>
            </Link>
            <IconButton className="sidebar-close mobile-only" icon="x" label="Close menu" onClick={() => setNavOpen(false)} />
          </div>

          <div className="side-scroll">
            {groups.map((g) => {
              const open = !g.collapsible || !closedGroups.has(g.id) || g.items.some(([h]) => active(h));
              return (
                <div key={g.id} className={`nav-group${open ? ' open' : ''}`}>
                  {g.collapsible ? (
                    <button type="button" className="nav-label nav-toggle" aria-expanded={open} onClick={() => toggleGroup(g.id)}>
                      <span>{g.label}</span><Icon name="chevronDown" size={13} />
                    </button>
                  ) : <div className="nav-label"><span>{g.label}</span></div>}
                  {open && <div className="nav-items">{g.items.map(link)}</div>}
                </div>
              );
            })}
            {LATER.map(([l, icon]) => <span key={l} className="nav-link soon" data-tip={`${l} (soon)`}><Icon name={icon} size={18} /><span className="nav-text">{l}</span><span className="nav-meta">Soon</span></span>)}
          </div>

          <div className="sidebar-foot">
            <div className="user-chip mobile-flex">
              <span className="avatar" aria-hidden>{initials(name)}</span>
              <span className="who"><span>{name}</span><small>{role ?? 'No role yet'}</small></span>
            </div>
            <Link href="/change-password" className="nav-link mobile-flex"><Icon name="key" size={18} /><span className="nav-text">Change password</span></Link>
            <button type="button" className="nav-link nav-button mobile-flex" onClick={signOut}><Icon name="logout" size={18} /><span className="nav-text">Sign out</span></button>
            <button type="button" className="nav-link nav-button collapse-btn desktop-only" onClick={toggleCollapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} data-tip={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
              <Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={18} /><span className="nav-text">Collapse sidebar</span>
            </button>
          </div>
        </nav>
        {navOpen && <button type="button" className="nav-scrim" onClick={() => setNavOpen(false)} aria-label="Close menu" />}

        <div className="workspace">
          <header className="topbar">
            <IconButton className="mobile-only" icon="menu" label="Open menu" aria-expanded={navOpen} onClick={() => setNavOpen(true)} />
            <div className="crumbs" aria-label="You are here">
              <span className="crumb-section">{sectionOf(path)}</span><Icon name="chevronRight" size={13} /><strong>{pageTitle(path)}</strong>
            </div>
            <span className="topbar-spacer" />
            <button type="button" className="search-trigger" onClick={() => setPalette(true)} aria-label="Search records (Ctrl+K)">
              <Icon name="search" /><span>Search or jump to…</span><Kbd>Ctrl K</Kbd>
            </button>
            <Menu label="Create" align="end" className="btn btn-primary topbar-create" trigger={<><Icon name="plus" /><span>Create</span></>}>
              <div className="menu-label">Create new</div>
              {CREATE.map(menuItem)}
            </Menu>
            <Notifications />
            <ThemeToggle />
            <Menu label="Your account" align="end" className="avatar-btn" trigger={<span className="avatar" aria-hidden>{initials(name)}</span>}>
              <div className="menu-who"><span className="avatar" aria-hidden>{initials(name)}</span><span><strong>{name}</strong><small>{role ?? 'No role yet'}</small></span></div>
              {menuItem(['/change-password', 'Change password', 'key'])}
              <button type="button" className="menu-item" role="menuitem" onClick={() => setHelp(true)}><Icon name="keyboard" size={16} /><span>Keyboard shortcuts</span></button>
              <div className="menu-sep" />
              <button type="button" className="menu-item danger" role="menuitem" onClick={signOut}><Icon name="logout" size={16} /><span>Sign out</span></button>
            </Menu>
          </header>
          <main id="main" className="main" tabIndex={-1}>{children}</main>
        </div>
      </div>
      {palette && <CommandPalette onClose={() => setPalette(false)} isAdmin={isAdmin} />}
      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
    </FeedbackProvider>
  );
}
