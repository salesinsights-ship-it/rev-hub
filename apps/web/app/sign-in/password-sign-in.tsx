'use client';
import { useState } from 'react';
import { authClient } from '@/lib/auth-client';
import { safeNext } from '@/lib/client';

/** Better Auth's answers, in plain words. Reasons from our own sign-in check arrive as the message itself. */
function explain(error: { status?: number; code?: string; message?: string }): string {
  const reason = error.message ?? '';
  if (error.status === 429) return 'Too many tries. Wait a minute, then try again.';
  if (reason === 'deactivated') return 'Your CRM access has been switched off. Ask a CRM admin.';
  if (reason === 'not_invited') return 'Your account has not been added to the CRM yet. Ask a CRM admin to add you.';
  if (reason === 'domain_not_allowed') return 'Please use your suraasa.com email address.';
  if (error.code === 'INVALID_EMAIL') return 'Enter a valid email address.';
  if (error.status === 401 || error.code === 'INVALID_EMAIL_OR_PASSWORD') {
    return 'That email and password do not match. If you have forgotten your password, ask a CRM admin for a new temporary one.';
  }
  return `Sign-in did not work: ${reason || 'please try again'}`;
}

export function PasswordSignIn() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        setBusy(true);
        setProblem('');
        const r = await authClient.signIn.email({ email: String(f.get('email') ?? '').trim(), password: String(f.get('password') ?? '') });
        if (r?.error) { setProblem(explain(r.error)); setBusy(false); return; }
        // Back to the page they were on (the app still sends anyone on a temporary password to "Choose your password" first).
        window.location.href = safeNext(new URLSearchParams(window.location.search).get('next'));
      }}
    >
      {problem && <div className="alert alert-danger" role="alert"><span>{problem}</span></div>}
      <label className="field"><span>Work email</span>
        <input className="input" name="email" type="email" autoComplete="username" placeholder="name@suraasa.com" required />
      </label>
      <label className="field"><span>Password</span>
        <input className="input" name="password" type="password" autoComplete="current-password" required />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}>{busy ? 'Signing in…' : 'Sign in with email'}</button>
    </form>
  );
}
