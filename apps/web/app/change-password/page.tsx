import { redirect } from 'next/navigation';
import { apiGet, type Me } from '@/lib/api';
import { ChangePasswordForm } from './form';

export const metadata = { title: 'Choose your password · Rev Hub' };

/** Outside the main app layout, so it still opens while someone is on a temporary password. */
export default async function ChangePasswordPage() {
  const me = await apiGet<Me>('/me');
  if (!me) redirect('/sign-in');
  return (
    <main className="signin single">
      <div className="signin-panel">
      <div className="card signin-card">
        <div className="brand"><img className="brand-mark" src="/icon.png" alt="" width={28} height={28} /><span className="brand-name"><b>Rev Hub</b><small>by <em>Suraasa</em></small></span></div>
        <div className="stack-sm">
          <h1>{me.mustChangePassword ? 'Choose your password' : me.hasPassword ? 'Change your password' : 'Set a password'}</h1>
          <p className="muted">
            {me.mustChangePassword
              ? 'You signed in with a temporary password. Choose your own now; you will use it from next time.'
              : 'Use at least 10 characters. A few unrelated words together are easy to remember and hard to guess.'}
          </p>
          <p className="muted small">Signed in as {me.email}</p>
        </div>
        <ChangePasswordForm needsCurrent={me.hasPassword} mustChange={me.mustChangePassword} />
      </div>
      </div>
    </main>
  );
}
