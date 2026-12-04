'use client';
import { useEffect, useState } from 'react';

/** Shows which address the link is for, then unsubscribes it when the person presses the button. */
export function Unsubscribe({ token }: { token: string }) {
  const [email, setEmail] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ask' | 'busy' | 'done' | 'bad'>('loading');
  useEffect(() => {
    fetch(`/api/email/unsubscribe/info?t=${encodeURIComponent(token)}`).then(async (r) => {
      if (!r.ok) { setState('bad'); return; }
      setEmail((await r.json()).email); setState('ask');
    }).catch(() => setState('bad'));
  }, [token]);
  if (state === 'loading') return <p className="muted">One moment…</p>;
  if (state === 'bad') return (
    <div className="stack-sm">
      <h1>This link does not work</h1>
      <p className="muted">It may have been cut short when it was copied. To stop these emails, reply to the email with the word “unsubscribe”.</p>
    </div>
  );
  if (state === 'done') return (
    <div className="stack-sm">
      <h1>You are unsubscribed</h1>
      <p className="muted">{email} will not get these emails from Suraasa any more.</p>
    </div>
  );
  return (
    <div className="stack">
      <div className="stack-sm">
        <h1>Unsubscribe</h1>
        <p className="muted">Stop getting these emails from Suraasa at <strong>{email}</strong>?</p>
      </div>
      <button type="button" className="btn btn-primary" disabled={state === 'busy'} onClick={async () => {
        setState('busy');
        const r = await fetch('/api/email/unsubscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ t: token }) }).catch(() => null);
        setState(r?.ok ? 'done' : 'bad');
      }}>{state === 'busy' ? 'Unsubscribing…' : 'Unsubscribe'}</button>
    </div>
  );
}
