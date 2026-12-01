import { apiGet, type Me } from '@/lib/api';

export default async function Home() {
  const me = (await apiGet<Me>('/me'))!;
  return (
    <>
      <h1>Welcome, {me.name.split(' ')[0]}</h1>
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span>Signed in as <strong>{me.email}</strong></span>
        <span className="muted">Role: {me.role ?? 'none yet'}</span>
      </div>
      <p className="muted" style={{ margin: 0 }}>Contacts, school branches, deals and pipelines are being built next.</p>
    </>
  );
}
