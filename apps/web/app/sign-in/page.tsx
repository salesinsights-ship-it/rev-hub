import { SignInButton } from './sign-in-button';

const REASONS: Record<string, string> = {
  domain_not_allowed: 'Please use your suraasa.com Google account.',
  not_invited: 'Your account has not been added to the CRM yet. Ask a CRM admin to add you.',
  unable_to_create_user: 'Your account has not been added to the CRM yet. Ask a CRM admin to add you.',
  signup_disabled: 'Your account has not been added to the CRM yet. Ask a CRM admin to add you.',
  deactivated: 'Your CRM access has been switched off. Ask a CRM admin.',
};

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const message = error ? REASONS[error] ?? 'Sign-in did not work. Please try again or ask a CRM admin.' : null;
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div className="card" style={{ width: 400, maxWidth: '100%', padding: 32, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ fontWeight: 700, fontSize: 20 }}>Suraasa CRM</div>
        <p className="muted" style={{ margin: 0 }}>Sign in with your Suraasa Google account.</p>
        {message && <p role="alert" style={{ margin: 0, color: 'var(--danger)' }}>{message}</p>}
        <SignInButton />
      </div>
    </main>
  );
}
