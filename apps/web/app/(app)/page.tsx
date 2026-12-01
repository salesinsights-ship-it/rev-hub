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
      <div className="toolbar"><a className="btn" href="/records/contacts">Contacts</a><a className="btn" href="/records/school-branches">School branches</a><a className="btn" href="/records/leads?status=new">New leads</a><a className="btn btn-primary" href="/deals/board">Deal board</a></div>
    </>
  );
}
