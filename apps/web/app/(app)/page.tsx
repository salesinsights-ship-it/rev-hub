import { displayName } from '@/lib/read-api';
import { redirect } from 'next/navigation';
import { apiGet, type Me } from '@/lib/api';
import { Home } from './home';

export default async function HomePage() {
  const me = await apiGet<Me>('/me');
  if (!me) redirect('/sign-in');
  return <Home firstName={displayName(me).split(' ')[0]} />;
}
