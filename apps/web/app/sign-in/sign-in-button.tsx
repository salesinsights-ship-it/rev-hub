'use client';
import { useState } from 'react';
import { authClient } from '@/lib/auth-client';

export function SignInButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-primary"
      aria-busy={busy || undefined}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await authClient.signIn.social({ provider: 'google', callbackURL: '/', errorCallbackURL: '/sign-in' });
        setBusy(false);
      }}
    >
      {busy ? 'Opening Google…' : 'Continue with Google'}
    </button>
  );
}
