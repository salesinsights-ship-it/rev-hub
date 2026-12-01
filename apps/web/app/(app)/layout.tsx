import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { apiGet, type Me } from '@/lib/api';
import { Nav } from './nav';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await apiGet<Me>('/me');
  if (!me) redirect('/sign-in');
  const isAdmin = me.role === 'Super Admin' || me.role === 'Org Admin';
  return (
    <div className="shell">
      <Nav isAdmin={isAdmin} name={me.name} />
      <main className="main">{children}</main>
    </div>
  );
}
