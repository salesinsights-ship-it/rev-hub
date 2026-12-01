'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';

const RECORDS: [string, string][] = [['/tasks', 'Tasks'], ['/records/contacts', 'Contacts'], ['/records/school-branches', 'School branches'], ['/records/school-groups', 'School groups'], ['/records/leads', 'Leads'], ['/deals/board', 'Deals']];
// Arrive in later stages; listed so people see where things will be.
const LATER = ['Segments', 'Reports'];

export function Nav({ isAdmin, name }: { isAdmin: boolean; name: string }) {
  const path = usePathname();
  const router = useRouter();
  const active = (href: string) => path === href || (href !== '/' && path.startsWith(href)) || (href === '/deals/board' && path.startsWith('/records/deals'));
  const link = (href: string, label: string) => <Link key={href} href={href} aria-current={active(href) ? 'page' : undefined}>{label}</Link>;
  return (
    <nav className="nav" aria-label="Main">
      <div className="brand">Suraasa CRM</div>
      {link('/', 'Home')}
      {RECORDS.map(([h, l]) => link(h, l))}
      {LATER.map((l) => <span key={l} className="soon">{l} <small>Soon</small></span>)}
      {isAdmin && <div className="nav-group">Settings</div>}
      {isAdmin && link('/settings/users', 'Users and teams')}
      {isAdmin && link('/settings/pipelines', 'Pipelines')}
      <div style={{ marginTop: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span className="muted">{name}</span>
        <button type="button" className="btn" onClick={async () => { await authClient.signOut(); router.replace('/sign-in'); }}>Sign out</button>
      </div>
    </nav>
  );
}
