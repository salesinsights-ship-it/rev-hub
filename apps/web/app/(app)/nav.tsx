'use client';
import { AnimatePresence, motion } from 'framer-motion';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { CommandPalette, ShortcutHelp, useShortcuts } from '@/components/command-palette';
import { Icon, type IconName } from '@/components/icons';
import { MotionProvider, PageMotion, SURAASA_EASE, SURAASA_SPRING } from '@/components/motion';
import { ThemeToggle } from '@/components/theme';
import { FeedbackProvider, IconButton, Kbd } from '@/components/ui';
import { authClient } from '@/lib/auth-client';
import { OBJECTS } from '@/lib/objects';

type Item = [href: string, label: string, icon: IconName];
const WORK: Item[] = [['/', 'Home', 'home'], ['/tasks', 'Tasks', 'tasks']];
const RECORDS: Item[] = [
  ['/records/contacts', 'Contacts', 'contact'],
  ['/records/school-branches', 'School branches', 'branch'],
  ['/records/school-groups', 'School groups', 'group'],
  ['/records/leads', 'Leads', 'lead'],
  ['/deals/board', 'Deals', 'deal'],
  ['/deals/forecast', 'Forecast', 'pipeline'],
];
// Arrive in later stages; listed so people see where things will be.
const LATER: [string, IconName][] = [['Segments', 'pipeline']];
const PIN_KEY = 'crm.nav.pinned';

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

interface Crumb { label: string; href?: string }

function breadcrumbsFor(path: string): Crumb[] {
  if (path === '/') return [{ label: 'Suraasa CRM' }, { label: 'Home' }];
  if (path.startsWith('/tasks')) return [{ label: 'Workspace', href: '/' }, { label: 'Tasks' }];
  if (path.startsWith('/records/')) {
    const [, , slug, id] = path.split('/');
    const obj = OBJECTS.find((o) => o.slug === slug);
    const label = obj?.plural ?? slug ?? 'Records';
    return id
      ? [{ label: 'CRM' }, { label, href: `/records/${slug}` }, { label: obj ? `${obj.singular} details` : 'Details' }]
      : [{ label: 'CRM' }, { label }];
  }
  if (path.startsWith('/deals/board')) return [{ label: 'CRM' }, { label: 'Deals board' }];
  if (path.startsWith('/deals/forecast')) return [{ label: 'CRM' }, { label: 'Deals', href: '/deals/board' }, { label: 'Revenue & forecast' }];
  if (path.startsWith('/import')) return [{ label: 'Tools' }, { label: 'Import' }];
  if (path.startsWith('/reports/')) {
    const id = path.split('/')[2];
    return [{ label: 'Tools' }, { label: 'Reports', href: '/reports' }, { label: id === 'new' ? 'New report' : 'Report' }];
  }
  if (path.startsWith('/reports')) return [{ label: 'Tools' }, { label: 'Reports' }];
  if (path.startsWith('/email/sent')) return [{ label: 'Tools' }, { label: 'Sent emails' }];
  if (path.startsWith('/email/send/')) return [{ label: 'Tools' }, { label: 'Sent emails', href: '/email/sent' }, { label: 'Send email' }];
  if (path.startsWith('/email/templates/')) {
    const id = path.split('/')[3];
    return [{ label: 'Tools' }, { label: 'Email templates', href: '/email/templates' }, { label: id === 'new' ? 'New template' : 'Edit template' }];
  }
  if (path.startsWith('/email/templates')) return [{ label: 'Tools' }, { label: 'Email templates' }];
  if (path.startsWith('/settings/users')) return [{ label: 'Settings', href: '/settings/users' }, { label: 'Users and teams' }];
  if (path.startsWith('/settings/pipelines')) return [{ label: 'Settings', href: '/settings/users' }, { label: 'Pipelines' }];
  if (path.startsWith('/settings/fields')) return [{ label: 'Settings', href: '/settings/users' }, { label: 'Custom fields' }];
  if (path.startsWith('/settings/email')) return [{ label: 'Settings', href: '/settings/users' }, { label: 'Email sending' }];
  if (path.startsWith('/settings/hygiene')) return [{ label: 'Settings', href: '/settings/users' }, { label: 'Database & hygiene' }];
  if (path.startsWith('/settings/integrations')) {
    const sub = path.slice('/settings/integrations'.length);
    if (!sub || sub === '/') return [{ label: 'Settings', href: '/settings/users' }, { label: 'Custom integrations' }];
    return [{ label: 'Settings', href: '/settings/users' }, { label: 'Custom integrations', href: '/settings/integrations' }, { label: sub.includes('/new') ? 'New integration' : sub.includes('/edit') ? 'Edit' : 'Details' }];
  }
  return [{ label: 'Rev Hub' }];
}

/** The app frame: Suraasa Navy collapsible/pinnable sidebar, sticky top bar with breadcrumbs, quick-create, command palette, and motion transitions. */
export function AppShell({ isAdmin, name, role, canImport, canCreate = true, children }: {
  isAdmin: boolean; name: string; role: string | null; canImport: boolean; canCreate?: boolean; children: ReactNode;
}) {
  const path = usePathname();
  const router = useRouter();
  const [navOpen, setNavOpen] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const quickRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(PIN_KEY);
      if (saved === '0') setPinned(false);
      else setPinned(true);
    } catch { /* storage off */ }
  }, []);
  useEffect(() => { setNavOpen(false); setQuickOpen(false); }, [path]);
  useEffect(() => {
    if (!quickOpen) return;
    const onDown = (e: MouseEvent) => { if (!quickRef.current?.contains(e.target as Node)) setQuickOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setQuickOpen(false); };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [quickOpen]);

  useShortcuts({ openPalette: () => setPalette(true), openHelp: () => setHelp(true) });

  const togglePin = () => {
    setPinned((p) => {
      const next = !p;
      try { localStorage.setItem(PIN_KEY, next ? '1' : '0'); } catch { /* storage off */ }
      return next;
    });
  };

  const active = (href: string) => (href === '/' ? path === '/' : href === '/deals/board' ? path.startsWith('/deals/board') || path.startsWith('/records/deals') : path.startsWith(href));
  const link = ([href, label, icon]: Item) => {
    const isCurrent = active(href);
    return (
      <Link key={href} href={href} className="nav-link" title={!pinned ? label : undefined} aria-current={isCurrent ? 'page' : undefined}>
        {isCurrent && <motion.span layoutId="nav-active-pill" className="nav-active-bg" transition={SURAASA_SPRING} aria-hidden />}
        <Icon name={icon} size={17} /><span>{label}</span>
      </Link>
    );
  };
  const crumbs = breadcrumbsFor(path);

  return (
    <MotionProvider>
      <FeedbackProvider>
        <a className="skip-link" href="#main">Skip to content</a>
        <div className={`shell${navOpen ? ' nav-open' : ''}${pinned ? ' nav-pinned' : ''}`}>
          <nav className="sidebar" aria-label="Main">
            <div className="sidebar-top">
              <Link href="/" className="brand" title="Rev Hub · Suraasa">
                <img className="brand-mark" src="/icon.png" alt="" width={26} height={26} />
                <span className="brand-title"><span>Rev Hub</span><span className="brand-sub">Suraasa</span></span>
              </Link>
              <IconButton
                className="pin-btn desktop-only"
                size="sm"
                icon="sidebar"
                label={pinned ? 'Collapse sidebar' : 'Pin sidebar open'}
                aria-pressed={pinned}
                onClick={togglePin}
              />
            </div>

            {WORK.map(link)}
            <div className="nav-label">Records</div>
            {RECORDS.map(link)}
            <div className="nav-label">Tools</div>
            {canImport && link(['/import', 'Import', 'upload'])}
            {link(['/reports', 'Reports', 'board'])}
            {link(['/email/sent', 'Sent emails', 'mail'])}
            {link(['/email/templates', 'Email templates', 'edit'])}
            {LATER.map(([l, icon]) => (
              <span key={l} className="nav-link soon" title={`${l}: coming in a later stage`}>
                <Icon name={icon} size={17} /><span>{l}</span><span className="nav-meta">Soon</span>
              </span>
            ))}
            {isAdmin && <div className="nav-label">Settings</div>}
            {isAdmin && link(['/settings/users', 'Users and teams', 'users'])}
            {isAdmin && link(['/settings/pipelines', 'Pipelines', 'pipeline'])}
            {isAdmin && link(['/settings/fields', 'Custom fields', 'table'])}
            {isAdmin && link(['/settings/integrations', 'Custom integrations', 'link'])}
            {isAdmin && link(['/settings/email', 'Email sending', 'mail'])}
            {isAdmin && link(['/settings/hygiene', 'Database & hygiene', 'shield'])}

            <div className="sidebar-foot">
              <div className="user-chip" title={`${name} · ${role ?? 'No role yet'}`}>
                <span className="avatar" aria-hidden>{initials(name)}</span>
                <span className="who"><span>{name}</span><small>{role ?? 'No role yet'}</small></span>
              </div>
              <Link href="/change-password" className="nav-link" title={!pinned ? 'Change password' : undefined}>
                <Icon name="key" size={17} /><span>Change password</span>
              </Link>
              <button type="button" className="nav-link nav-button" title={!pinned ? 'Sign out' : undefined} onClick={async () => { await authClient.signOut(); router.replace('/sign-in'); }}>
                <Icon name="logout" size={17} /><span>Sign out</span>
              </button>
            </div>
          </nav>
          {navOpen && <div className="nav-scrim" onClick={() => setNavOpen(false)} aria-hidden />}

          <div className="workspace">
            <header className="topbar">
              <IconButton className="mobile-only" icon="menu" label="Open menu" onClick={() => setNavOpen(true)} />
              <nav className="breadcrumbs" aria-label="Breadcrumb">
                {crumbs.map((c, idx) => (
                  <Fragment key={`${c.label}-${idx}`}>
                    {idx > 0 && <Icon name="chevronRight" size={13} className="crumb-sep" />}
                    {c.href ? <Link href={c.href}>{c.label}</Link> : <span className={idx === crumbs.length - 1 ? 'crumb-cur' : undefined}>{c.label}</span>}
                  </Fragment>
                ))}
              </nav>
              <span className="topbar-spacer" />
              <div className="topbar-tools">
                <button type="button" className="search-trigger" onClick={() => setPalette(true)} aria-label="Search records (Ctrl+K)">
                  <Icon name="search" size={15} /><span>Search or jump to…</span><Kbd>Ctrl K</Kbd>
                </button>
                {canCreate && (
                  <div className="quick-create" ref={quickRef}>
                    <IconButton
                      icon="plus"
                      label="Quick create"
                      aria-expanded={quickOpen}
                      aria-haspopup="menu"
                      onClick={() => setQuickOpen((o) => !o)}
                    />
                    <AnimatePresence>
                      {quickOpen && (
                        <motion.div
                          className="quick-menu"
                          role="menu"
                          aria-label="Quick create"
                          initial={{ opacity: 0, y: -4, scale: 0.97 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -4, scale: 0.97 }}
                          transition={{ duration: 0.14, ease: SURAASA_EASE }}
                        >
                          <div className="quick-menu-head">Quick create</div>
                          <Link href="/records/contacts?new=1" role="menuitem"><Icon name="contact" size={15} />New contact</Link>
                          <Link href="/records/leads?new=1" role="menuitem"><Icon name="lead" size={15} />New lead</Link>
                          <Link href="/records/deals?new=1" role="menuitem"><Icon name="deal" size={15} />New deal</Link>
                          <Link href="/records/school-branches?new=1" role="menuitem"><Icon name="branch" size={15} />New school branch</Link>
                          <Link href="/records/school-groups?new=1" role="menuitem"><Icon name="group" size={15} />New school group</Link>
                          <Link href="/tasks?new=1" role="menuitem"><Icon name="tasks" size={15} />New task</Link>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}
                <ThemeToggle />
                <IconButton className="desktop-only" icon="keyboard" label="Keyboard shortcuts (?)" onClick={() => setHelp(true)} />
              </div>
            </header>
            <main id="main" className="main" tabIndex={-1}>
              <PageMotion routeKey={path}>{children}</PageMotion>
            </main>
          </div>
        </div>
        {palette && <CommandPalette onClose={() => setPalette(false)} isAdmin={isAdmin} />}
        {help && <ShortcutHelp onClose={() => setHelp(false)} />}
      </FeedbackProvider>
    </MotionProvider>
  );
}
