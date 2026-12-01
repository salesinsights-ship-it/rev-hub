'use client';
import { useEffect, useState } from 'react';
import { isAdminRole, resetLookups, useMe } from '@/components/lookups';
import { api } from '@/lib/client';
import { Icon } from '@/components/icons';
import { when } from '@/lib/objects';
import { Alert, Badge, Button, Card, Dialog, EmptyState, PageHeader, SkeletonRows, toneFor, useFeedback } from '@/components/ui';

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
  const { toast } = useFeedback();
  const [leaving, setLeaving] = useState<User | null>(null);
  const load = async () => {
    const [u, r, t] = await Promise.all([api<User[]>('GET', '/users'), api<Role[]>('GET', '/roles'), api<Team[]>('GET', '/teams')]);
    setUsers(u); setRoles(r); setTeams(t); resetLookups();
  };
  useEffect(() => { if (me && isAdminRole(me.role)) load().catch((e) => setError(e.message)); }, [me]);
  const run = async (fn: () => Promise<unknown>, done?: string) => { setError(''); try { await fn(); await load(); if (done) toast(done); } catch (e) { toast((e as Error).message, 'danger'); } };

  if (me && !isAdminRole(me.role)) return <Card><EmptyState icon="users" title="Only CRM admins can see this page" /></Card>;
  return (
    <>
      <PageHeader title="Users and teams" description="People sign in with their Suraasa Google account. Add them here first; anyone not added cannot get in." />
      {error && <Alert onRetry={() => load().catch((e) => setError(e.message))}>{error}</Alert>}

      <Card title="Add a person">
      <form className="toolbar" onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget); const form = e.currentTarget;
        run(() => api('POST', '/users', { name: f.get('name'), email: f.get('email'), roleId: f.get('roleId'), teamIds: f.get('teamId') ? [f.get('teamId')] : [] }), `${f.get('name')} can now sign in with Google.`).then(() => form.reset());
      }}>
        <input className="input grow" name="name" placeholder="Full name" required aria-label="Full name" />
        <input className="input grow" name="email" type="email" placeholder="name@suraasa.com" required aria-label="Work email" pattern=".+@suraasa\.com" title="Use a suraasa.com address" />
        <select key={roles.length} className="input w-auto" name="roleId" required aria-label="Role" defaultValue={roles.find((r) => r.name === 'Sales Rep')?.id}>
          {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select className="input w-auto" name="teamId" aria-label="Team"><option value="">No team</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <Button variant="primary" icon="plus">Add person</Button>
      </form>
      </Card>

      <div className="card card-flush table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Team</th><th>Status</th><th>Last sign-in</th><th /></tr></thead>
          <tbody>
            {!users && <SkeletonRows cols={7} rows={4} />}
            {users?.map((u) => (
              <tr key={u.id}>
                <td><strong>{u.name}</strong>{u.id === me?.id && <span className="muted"> (you)</span>}</td>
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
                <td><Badge tone={toneFor(u.status)}>{u.status === 'deactivated' ? 'Switched off' : u.status === 'invited' ? 'Invited' : 'Active'}</Badge></td>
                <td className="muted">{u.lastLoginAt ? when(u.lastLoginAt, true) : 'Never'}</td>
                <td>
                  {u.status === 'deactivated'
                    ? <button className="link-btn" onClick={() => run(() => api('POST', `/users/${u.id}/reactivate`), `${u.name} can sign in again.`)}>Switch back on</button>
                    : u.id !== me?.id && <button className="link-btn danger" onClick={() => setLeaving(u)}>Switch off</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Card title="Teams">
        <div className="stack">
        <p className="muted">Sales Managers edit their team’s records; reps see their team’s deals.</p>
        {teams.length === 0 ? <p className="muted small">No teams yet.</p> : <ul className="links">{teams.map((t) => <li key={t.id}><Icon name="users" size={14} className="muted" /><span>{t.name}</span><span className="sub">{t.memberIds.length} {t.memberIds.length === 1 ? 'person' : 'people'}</span></li>)}</ul>}
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const form = e.currentTarget; run(() => api('POST', '/teams', { name: f.get('name') }), `Team “${f.get('name')}” added.`).then(() => form.reset()); }}>
          <input className="input grow" name="name" placeholder="New team name" required aria-label="New team name" />
          <Button icon="plus">Add team</Button>
        </form>
        </div>
      </Card>

      {leaving && (
        <Dialog title={`Switch off ${leaving.name}?`} description="They are signed out at once and cannot sign in again. You can switch them back on later." onClose={() => setLeaving(null)}>
          <form className="form" onSubmit={(e) => {
            e.preventDefault(); const to = new FormData(e.currentTarget).get('reassignTo') || null;
            run(() => api('POST', `/users/${leaving.id}/deactivate`, { reassignTo: to }), `${leaving.name} is switched off.`).then(() => setLeaving(null));
          }}>
            <label className="field"><span>Give their contacts, schools, leads and deals to</span>
              <select className="input" name="reassignTo"><option value="">Nobody, keep them as they are</option>{users?.filter((u) => u.id !== leaving.id && u.status !== 'deactivated').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            </label>
            <div className="form-actions"><Button variant="danger">Switch off</Button><Button type="button" onClick={() => setLeaving(null)}>Cancel</Button></div>
          </form>
        </Dialog>
      )}
    </>
  );
}
