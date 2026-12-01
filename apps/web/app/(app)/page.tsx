import { apiGet, type Me } from '@/lib/api';
import { Home } from './home';

export default async function HomePage() {
  const me = (await apiGet<Me>('/me'))!;
  return <Home firstName={me.name.split(' ')[0] ?? me.name} />;
}
