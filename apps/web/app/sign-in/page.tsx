import { PasswordSignIn } from './password-sign-in';
import { SignInButton } from './sign-in-button';

const REASONS: Record<string, string> = {
  domain_not_allowed: 'Please use your suraasa.com Google account.',
  not_invited: 'Your account has not been added to the CRM yet. Ask a CRM admin to add you.',
  unable_to_create_user: 'Your account has not been added to the CRM yet. Ask a CRM admin to add you.',
  signup_disabled: 'Your account has not been added to the CRM yet. Ask a CRM admin to add you.',
  deactivated: 'Your CRM access has been switched off. Ask a CRM admin.',
};

export const metadata = { title: 'Sign in · Rev Hub' };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const message = error ? REASONS[error] ?? 'Sign-in did not work. Please try again or ask a CRM admin.' : null;
  return (
    <main className="signin">
      <div className="card signin-card">
        <div className="brand"><img className="brand-mark" src="/icon.png" alt="" width={28} height={28} /><span>Rev Hub</span></div>
        <div className="stack-sm">
          <h1>Sign in</h1>
          <p className="muted">Use your Suraasa Google account, or the email and password a CRM admin gave you. Only people a CRM admin has added can get in.</p>
        </div>
        {message && <div className="alert alert-danger" role="alert"><span>{message}</span></div>}
        <SignInButton />
        <div className="or-divider" role="separator"><span>or</span></div>
        <PasswordSignIn />
        <p className="muted small">Internal tool for the Suraasa team. Your activity in the CRM is logged.</p>
      </div>
    </main>
  );
}
