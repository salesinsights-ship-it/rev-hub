'use client';
import { useEffect, useState } from 'react';
import { isAdminRole, resetLookups, useMe } from '@/components/lookups';
import { api } from '@/lib/client';
import { when } from '@/lib/objects';

interface User { id: string; email: string; name: string; status: string; lastLoginAt: string | null; roleId: string | null; role: string | null; teamIds: string[] }
interface Role { id: string; name: string }
interface Team { id: string; name: string; memberIds: string[] }

/** Admins add people, change their role and team, and switch off leavers (FR-AU-2). */
export default function UsersPage() {
  const me = useMe();
  const [users, setUsers] = useState<User[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [leaving, setLeaving] = useState<User | null>(null);
  const load = async () => {
    const [u, r, t] = await Promise.all([api<User[]>('GET', '/users'), api<Role[]>('GET', '/roles'), api<Team[]>('GET', '/teams')]);
    setUsers(u); setRoles(r); setTeams(t); resetLookups();
  };
  useEffect(() => { if (me && isAdminRole(me.role)) load().catch((e) => setError(e.message)); }, [me]);
  const run = async (fn: () => Promise<unknown>, done?: string) => { setError(''); setNotice(''); try { await fn(); await load(); if (done) setNotice(done); } catch (e) { setError((e as Error).message); } };

  if (me && !isAdminRole(me.role)) return <p>Only CRM admins can see this page.</p>;
  return (
    <>
      <h1>Users</h1>
      <p className="muted" style={{ margin: 0 }}>People sign in with their Google account. Add them here first; anyone not added cannot get in.</p>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}

      <form className="card toolbar" onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget); const form = e.currentTarget;
        run(() => api('POST', '/users', { name: f.get('name'), email: f.get('email'), roleId: f.get('roleId'), teamIds: f.get('teamId') ? [f.get('teamId')] : [] }), `${f.get('name')} can now sign in with Google.`).then(() => form.reset());
      }}>
        <h2 style={{ width: '100%' }}>Add a person</h2>
        <input className="input" name="name" placeholder="Full name" required style={{ maxWidth: 220 }} aria-label="Full name" />
        <input className="input" name="email" type="email" placeholder="name@suraasa.com" required style={{ maxWidth: 260 }} aria-label="Work email" />
        <select key={roles.length} className="input" name="roleId" required style={{ maxWidth: 180 }} aria-label="Role" defaultValue={roles.find((r) => r.name === 'Sales Rep')?.id}>
          {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select className="input" name="teamId" style={{ maxWidth: 180 }} aria-label="Team"><option value="">No team</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <button className="btn btn-primary">Add</button>
      </form>

      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Team</th><th>Status</th><th>Last sign-in</th><th /></tr></thead>
          <tbody>
            {users?.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>
                  <select className="input compact" aria-label={`Role for ${u.name}`} value={u.roleId ?? ''} disabled={u.status === 'deactivated'} onChange={(e) => run(() => api('PATCH', `/users/${u.id}`, { roleId: e.target.value }), `${u.name} is now ${roles.find((r) => r.id === e.target.value)?.name}.`)}>
                    {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </td>
                <td>
                  <select className="input compact" aria-label={`Team for ${u.name}`} value={u.teamIds[0] ?? ''} disabled={u.status === 'deactivated'} onChange={(e) => run(() => api('PATCH', `/users/${u.id}`, { teamIds: e.target.value ? [e.target.value] : [] }))}>
                    <option value="">No team</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </td>
                <td><span className={`pill ${u.status === 'active' ? 'active' : ''}`}>{u.status === 'deactivated' ? 'switched off' : u.status}</span></td>
                <td className="muted">{u.lastLoginAt ? when(u.lastLoginAt, true) : 'Never'}</td>
                <td>
                  {u.status === 'deactivated'
                    ? <button className="link-btn" onClick={() => run(() => api('POST', `/users/${u.id}/reactivate`), `${u.name} can sign in again.`)}>Switch back on</button>
                    : u.id !== me?.id && <button className="link-btn" onClick={() => setLeaving(u)}>Switch off</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="card">
        <h2 style={{ marginBottom: 8 }}>Teams</h2>
        <p className="muted" style={{ marginTop: 0 }}>Sales Managers edit their team’s records; reps see their team’s deals.</p>
        <ul className="links">{teams.map((t) => <li key={t.id}>{t.name} <span className="muted">· {t.memberIds.length} people</span></li>)}</ul>
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const form = e.currentTarget; run(() => api('POST', '/teams', { name: f.get('name') })).then(() => form.reset()); }}>
          <input className="input" name="name" placeholder="New team name" required style={{ maxWidth: 240 }} aria-label="New team name" />
          <button className="btn">Add team</button>
        </form>
      </section>

      {leaving && (
        <div className="drawer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setLeaving(null); }}>
          <aside className="drawer" role="dialog" aria-modal="true" aria-label={`Switch off ${leaving.name}`}>
            <h2>Switch off {leaving.name}</h2>
            <p className="muted">They are signed out at once and cannot sign in again. Their contacts, schools, leads and deals can go to someone else now.</p>
            <form className="form" onSubmit={(e) => {
              e.preventDefault(); const to = new FormData(e.currentTarget).get('reassignTo') || null;
              run(() => api('POST', `/users/${leaving.id}/deactivate`, { reassignTo: to }), `${leaving.name} is switched off.`).then(() => setLeaving(null));
            }}>
              <label className="field"><span>Give their records to</span>
                <select className="input" name="reassignTo"><option value="">Keep them as they are</option>{users?.filter((u) => u.id !== leaving.id && u.status !== 'deactivated').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
              </label>
              <div style={{ display: 'flex', gap: 8 }}><button className="btn btn-primary">Switch off</button><button type="button" className="btn" onClick={() => setLeaving(null)}>Cancel</button></div>
            </form>
          </aside>
        </div>
      )}
    </>
  );
}
