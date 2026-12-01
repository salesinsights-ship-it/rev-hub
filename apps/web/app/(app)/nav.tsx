'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';

// Record screens arrive in Stages 7-9; they are listed so people see where things will be.
const LATER = ['Contacts', 'School branches', 'School groups', 'Leads', 'Deals', 'Tasks', 'Segments', 'Reports'];

export function Nav({ isAdmin, name }: { isAdmin: boolean; name: string }) {
  const path = usePathname();
  const router = useRouter();
  const link = (href: string, label: string) => (
    <Link href={href} aria-current={path === href ? 'page' : undefined}>{label}</Link>
  );
  return (
    <nav className="nav" aria-label="Main">
      <div className="brand">Suraasa CRM</div>
      {link('/', 'Home')}
      {LATER.map((l) => <span key={l} className="soon">{l} <small>Soon</small></span>)}
      {isAdmin && link('/settings/users', 'Users')}
      <div style={{ marginTop: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span className="muted">{name}</span>
        <button type="button" className="btn" onClick={async () => { await authClient.signOut(); router.replace('/sign-in'); }}>Sign out</button>
      </div>
    </nav>
  );
}
