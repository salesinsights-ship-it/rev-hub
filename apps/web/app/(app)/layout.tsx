import type { ReactNode } from 'react';
import { displayName } from '@/lib/read-api';
import { redirect } from 'next/navigation';
import { apiGet, type Me } from '@/lib/api';
import { AppShell } from './nav';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await apiGet<Me>('/me');
  if (!me) redirect('/sign-in');
  // Someone signed in with a temporary password must choose their own before using the CRM.
  if (me.mustChangePassword) redirect('/change-password');
  const isAdmin = me.role === 'Super Admin' || me.role === 'Org Admin';
  return (
    <AppShell isAdmin={isAdmin} name={displayName(me)} role={me.role} canImport={isAdmin || me.role === 'Sales Manager'}>
      {children}
    </AppShell>
  );
}
