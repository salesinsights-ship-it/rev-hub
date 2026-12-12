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
      <section className="signin-hero" aria-hidden>
        <div className="brand"><img className="brand-mark" src="/icon.png" alt="" width={36} height={36} /><span className="brand-name"><b>Rev Hub</b><small>by <em>Suraasa</em></small></span></div>
        <div>
          <h2>Every school, teacher and deal in <span>one place</span>.</h2>
          <p>The revenue workspace for Suraasa&apos;s sales team: leads, follow-ups, pipeline and reports.</p>
        </div>
        {/* A quiet illustration of the work inside (no real figures), floating in on arrival. */}
        <div className="signin-preview">
          <div className="sp-card sp-a">
            <span className="sp-chip">Follow-up · Today</span>
            <b>Call the principal about the demo</b>
            <span className="sp-line" /><span className="sp-line short" />
          </div>
          <div className="sp-card sp-b">
            <span className="sp-chip lime">Pipeline</span>
            <span className="sp-bars"><i style={{ height: '38%' }} /><i style={{ height: '62%' }} /><i style={{ height: '48%' }} /><i style={{ height: '80%' }} /><i className="hi" style={{ height: '96%' }} /></span>
          </div>
          <div className="sp-card sp-c">
            <span className="sp-dot" />
            <span><b>Lead qualified</b><small>Deal created in the TDC pipeline</small></span>
          </div>
        </div>
        <ul className="signin-points">
          <li>Leads and contacts</li><li>Deal pipeline</li><li>Follow-ups</li><li>Reports</li>
        </ul>
      </section>
      <div className="signin-panel">
        <div className="card signin-card">
          <div className="brand mobile-brand"><img className="brand-mark" src="/icon.png" alt="" width={28} height={28} /><span className="brand-name"><b>Rev Hub</b><small>by <em>Suraasa</em></small></span></div>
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
      </div>
    </main>
  );
}
