'use client';
import { useState } from 'react';
import { authClient } from '@/lib/auth-client';
import { safeNext } from '@/lib/client';

/** Shown when this copy of the CRM has no Google sign-in app configured yet (a new computer, for example). */
const NOT_SET_UP = 'Google sign-in is not set up on this CRM yet. Sign in with your email and password below instead.';

function GoogleMark() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.85z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.87-3c-1.07.72-2.44 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.27v3.11A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.27 14.28A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.37-2.28V6.61H1.27A12 12 0 0 0 0 12c0 1.94.46 3.77 1.27 5.39l4-3.11z" />
      <path fill="#EA4335" d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.61l4 3.11c.95-2.85 3.6-4.96 6.73-4.96z" />
    </svg>
  );
}

export function SignInButton() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <div className="stack-sm">
      {problem && <div className="alert alert-warning" role="alert"><span>{problem}</span></div>}
      <button
        type="button"
        className="btn signin-sso"
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setProblem('');
          const r = await authClient.signIn.social({
            provider: 'google',
            callbackURL: safeNext(new URLSearchParams(window.location.search).get('next')),
            errorCallbackURL: '/sign-in',
          });
          if (r?.error) {
            setProblem(r.error.status === 404 || /provider/i.test(r.error.message ?? '') ? NOT_SET_UP : `Sign-in did not start: ${r.error.message ?? 'please try again'}`);
          }
          setBusy(false);
        }}
      >
        {busy ? <span className="spinner" aria-hidden /> : <GoogleMark />}
        <span>{busy ? 'Opening Google…' : 'Continue with Google'}</span>
      </button>
    </div>
  );
}
