'use client';
import { ColoredSelect } from '@/components/colored-select';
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
  const [resetting, setResetting] = useState<User | null>(null);
  const [issued, setIssued] = useState<{ user: User; password: string } | null>(null);
  // Only a Super Admin can give the Super Admin role or change a Super Admin (the API enforces this too).
  const iAmSuper = me?.role === 'Super Admin';
  const assignable = roles.filter((r) => iAmSuper || r.name !== 'Super Admin');
  const locked = (u: User) => !iAmSuper && u.role === 'Super Admin';
  const load = async () => {
    const [u, r, t] = await Promise.all([api<User[]>('GET', '/users'), api<Role[]>('GET', '/roles'), api<Team[]>('GET', '/teams')]);
    setUsers(u); setRoles(r); setTeams(t); resetLookups();
  };
  useEffect(() => { if (me && isAdminRole(me.role)) load().catch((e) => setError(e.message)); }, [me]);
  const run = async (fn: () => Promise<unknown>, done?: string) => { setError(''); try { await fn(); await load(); if (done) toast(done); } catch (e) { toast((e as Error).message, 'danger'); } };

  if (me && !isAdminRole(me.role)) return <Card><EmptyState icon="users" title="Only CRM admins can see this page" /></Card>;
  return (
    <>
      <PageHeader title="Users and teams" description="Add people here first; anyone not added cannot get in. They sign in with their Suraasa Google account, or with a temporary password you give them here." />
      {error && <Alert onRetry={() => load().catch((e) => setError(e.message))}>{error}</Alert>}

      <Card title="Add a person">
      <form className="toolbar" onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget); const form = e.currentTarget;
        run(() => api('POST', '/users', { name: f.get('name'), email: f.get('email'), roleId: f.get('roleId'), teamIds: f.get('teamId') ? [f.get('teamId')] : [] }), `${f.get('name')} is added. Use “Set password” in their row to let them sign in with email.`).then(() => form.reset());
      }}>
        <input className="input grow" name="name" placeholder="Full name" required aria-label="Full name" />
        <input className="input grow" name="email" type="email" placeholder="name@suraasa.com" required aria-label="Work email" pattern=".+@suraasa\.com" title="Use a suraasa.com address" />
        <ColoredSelect key={roles.length} className="input w-auto" name="roleId" required aria-label="Role" defaultValue={roles.find((r) => r.name === 'Sales Rep')?.id}>
          {assignable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </ColoredSelect>
        <ColoredSelect className="input w-auto" name="teamId" aria-label="Team"><option value="">No team</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</ColoredSelect>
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
                  <ColoredSelect className="input compact" aria-label={`Role for ${u.name}`} value={u.roleId ?? ''} disabled={u.status === 'deactivated' || locked(u)} title={locked(u) ? 'Only a Super Admin can change a Super Admin' : undefined} onChange={(e) => run(() => api('PATCH', `/users/${u.id}`, { roleId: e.target.value }), `${u.name} is now ${roles.find((r) => r.id === e.target.value)?.name}.`)}>
                    {(locked(u) ? roles : assignable).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </ColoredSelect>
                </td>
                <td>
                  <ColoredSelect className="input compact" aria-label={`Team for ${u.name}`} value={u.teamIds[0] ?? ''} disabled={u.status === 'deactivated' || locked(u)} onChange={(e) => run(() => api('PATCH', `/users/${u.id}`, { teamIds: e.target.value ? [e.target.value] : [] }))}>
                    <option value="">No team</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </ColoredSelect>
                </td>
                <td><Badge tone={toneFor(u.status)}>{u.status === 'deactivated' ? 'Switched off' : u.status === 'invited' ? 'Invited' : 'Active'}</Badge></td>
                <td className="muted">{u.lastLoginAt ? when(u.lastLoginAt, true) : 'Never'}</td>
                <td>
                  {locked(u) ? null : u.status === 'deactivated'
                    ? <button className="link-btn" onClick={() => run(() => api('POST', `/users/${u.id}/reactivate`), `${u.name} can sign in again.`)}>Switch back on</button>
                    : u.id !== me?.id && (
                      <span className="row-actions">
                        <button className="link-btn" onClick={() => setResetting(u)}>Set password</button>
                        <button className="link-btn danger" onClick={() => setLeaving(u)}>Switch off</button>
                      </span>
                    )}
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

      {resetting && (
        <Dialog title={`Give ${resetting.name} a temporary password?`} description="Use this for someone new, or someone who has forgotten their password. Any password they had stops working and they are signed out. They must choose their own password when they sign in." onClose={() => setResetting(null)}>
          <div className="form-actions">
            <Button variant="primary" icon="key" onClick={async () => {
              const u = resetting;
              setResetting(null);
              try { const r = await api<{ password: string }>('POST', `/users/${u.id}/password`); setIssued({ user: u, password: r.password }); }
              catch (e) { toast((e as Error).message, 'danger'); }
            }}>Make temporary password</Button>
            <Button onClick={() => setResetting(null)}>Cancel</Button>
          </div>
        </Dialog>
      )}

      {issued && (
        <Dialog title={`Temporary password for ${issued.user.name}`} description="This is shown only once. Give it to them in person or on a call, not by email or chat. They sign in with their email and this password, then choose their own." onClose={() => setIssued(null)}>
          <div className="stack">
            <p className="muted small">Email: <strong>{issued.user.email}</strong></p>
            <div className="temp-password" aria-label="Temporary password">{issued.password}</div>
            <div className="form-actions">
              <Button variant="primary" onClick={() => { navigator.clipboard?.writeText(issued.password).then(() => toast('Copied.'), () => {}); }}>Copy</Button>
              <Button onClick={() => setIssued(null)}>Done</Button>
            </div>
          </div>
        </Dialog>
      )}

      {leaving && (
        <Dialog title={`Switch off ${leaving.name}?`} description="They are signed out at once and cannot sign in again. You can switch them back on later." onClose={() => setLeaving(null)}>
          <form className="form" onSubmit={(e) => {
            e.preventDefault(); const to = new FormData(e.currentTarget).get('reassignTo') || null;
            run(() => api('POST', `/users/${leaving.id}/deactivate`, { reassignTo: to }), `${leaving.name} is switched off.`).then(() => setLeaving(null));
          }}>
            <label className="field"><span>Give their contacts, schools, leads and deals to</span>
              <ColoredSelect className="input" name="reassignTo"><option value="">Nobody, keep them as they are</option>{users?.filter((u) => u.id !== leaving.id && u.status !== 'deactivated').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</ColoredSelect>
            </label>
            <div className="form-actions"><Button variant="danger">Switch off</Button><Button type="button" onClick={() => setLeaving(null)}>Cancel</Button></div>
          </form>
        </Dialog>
      )}
    </>
  );
}
