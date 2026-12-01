import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { apiGet, type Me } from '@/lib/api';
import { AppShell } from './nav';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await apiGet<Me>('/me');
  if (!me) redirect('/sign-in');
  const isAdmin = me.role === 'Super Admin' || me.role === 'Org Admin';
  return (
    <AppShell isAdmin={isAdmin} name={me.name} role={me.role} canImport={isAdmin || me.role === 'Sales Manager'}>
      {children}
    </AppShell>
  );
}
