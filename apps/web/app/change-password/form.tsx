'use client';
import { useState } from 'react';
import { api } from '@/lib/client';
import { authClient } from '@/lib/auth-client';

export function ChangePasswordForm({ needsCurrent, mustChange }: { needsCurrent: boolean; mustChange: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const newPassword = String(f.get('newPassword') ?? '');
        if (newPassword !== String(f.get('confirm') ?? '')) { setProblem('The two new passwords are not the same.'); return; }
        setBusy(true);
        setProblem('');
        try {
          await api('POST', '/me/password', { currentPassword: needsCurrent ? String(f.get('currentPassword') ?? '') : undefined, newPassword });
          window.location.href = '/';
        } catch (err) {
          setProblem((err as Error).message);
          setBusy(false);
        }
      }}
    >
      {problem && <div className="alert alert-danger" role="alert"><span>{problem}</span></div>}
      {needsCurrent && (
        <label className="field"><span>{mustChange ? 'Temporary password' : 'Current password'}</span>
          <input className="input" name="currentPassword" type="password" autoComplete="current-password" required />
        </label>
      )}
      <label className="field"><span>New password</span>
        <input className="input" name="newPassword" type="password" autoComplete="new-password" minLength={10} maxLength={128} required />
        <span className="hint">At least 10 characters.</span>
      </label>
      <label className="field"><span>New password again</span>
        <input className="input" name="confirm" type="password" autoComplete="new-password" minLength={10} maxLength={128} required />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}>{busy ? 'Saving…' : 'Save password'}</button>
      {mustChange
        ? <button type="button" className="link-btn" onClick={async () => { await authClient.signOut(); window.location.href = '/sign-in'; }}>Sign out</button>
        : <a className="link-btn" href="/">Back to the CRM</a>}
    </form>
  );
}
