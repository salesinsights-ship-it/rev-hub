import { apiGet } from '@/lib/api';

interface Row { id: string; email: string; name: string; status: string; lastLoginAt: string | null }

export default async function UsersPage() {
  const rows = await apiGet<Row[]>('/users');
  if (!rows) return <p>Only CRM admins can see this page.</p>;
  return (
    <>
      <h1>Users</h1>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Status</th><th>Last sign-in</th></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td><span className={`pill ${u.status === 'active' ? 'active' : ''}`}>{u.status}</span></td>
                <td className="muted">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : 'Never'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
