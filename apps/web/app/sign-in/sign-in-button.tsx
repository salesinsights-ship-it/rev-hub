'use client';
import { useState } from 'react';
import { authClient } from '@/lib/auth-client';
import { safeNext } from '@/lib/client';

/** Shown when this copy of the CRM has no Google sign-in app configured yet (a new computer, for example). */
const NOT_SET_UP = 'Google sign-in is not set up on this CRM yet. Sign in with your email and password below instead.';

export function SignInButton() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <>
    {problem && <div className="alert alert-danger" role="alert"><span>{problem}</span></div>}
    <button
      type="button"
      className="btn btn-primary"
      aria-busy={busy || undefined}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        setProblem('');
        const r = await authClient.signIn.social({ provider: 'google', callbackURL: safeNext(new URLSearchParams(window.location.search).get('next')), errorCallbackURL: '/sign-in' });
        if (r?.error) setProblem(r.error.status === 404 || /provider/i.test(r.error.message ?? '') ? NOT_SET_UP : `Sign-in did not start: ${r.error.message ?? 'please try again'}`);
        setBusy(false);
      }}
    >
      {busy ? 'Opening Google…' : 'Continue with Google'}
    </button>
    </>
  );
}
