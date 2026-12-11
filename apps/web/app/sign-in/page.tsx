import { Icon } from '@/components/icons';
import { ThemeToggle } from '@/components/theme';
import { SignInBoxMotion, SignInMotionRoot, SignInPitchMotion } from './motion-wrappers';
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
    <SignInMotionRoot>
      <main className="signin-shell">
        <header className="signin-pill-nav">
          <div className="brand">
            <img className="brand-mark" src="/icon.png" alt="" width={28} height={28} />
            <span className="brand-title"><span>Rev Hub</span><span className="brand-sub">Suraasa</span></span>
          </div>
          <div className="signin-pill-links" aria-hidden="true">
            <span>School Partnerships</span>
            <span>Sales Pipelines</span>
            <span>Outreach &amp; Tasks</span>
          </div>
          <div className="signin-pill-actions">
            <ThemeToggle />
            <span className="signin-pill-badge">Internal CRM</span>
          </div>
        </header>

        <div className="signin-grid">
          <SignInPitchMotion>
            <span className="signin-eyebrow">Trusted across Suraasa’s partner school network</span>
            <h2>The Revenue Platform for Suraasa’s School Partnerships.</h2>
            <p>Manage school groups, branches, contacts, leads, and product pipelines across TDC, SURE, HIRE, and CPAT in one calm workspace.</p>

            <div className="signin-glass-panel">
              <ul className="signin-features">
                <li>
                  <span className="signin-feat-icon" aria-hidden><Icon name="deal" size={16} /></span>
                  <div>
                    <strong>Pipelines &amp; weighted forecast</strong>
                    <span>Drag-and-drop deal boards, stage history, and live INR revenue tracking.</span>
                  </div>
                </li>
                <li>
                  <span className="signin-feat-icon" aria-hidden><Icon name="branch" size={16} /></span>
                  <div>
                    <strong>School &amp; contact intelligence</strong>
                    <span>Linked school groups, contacts, property audit trails, and instant search.</span>
                  </div>
                </li>
                <li>
                  <span className="signin-feat-icon" aria-hidden><Icon name="tasks" size={16} /></span>
                  <div>
                    <strong>Follow-ups &amp; outreach</strong>
                    <span>India-time follow-ups, call/meeting timelines, and bulk email tracking.</span>
                  </div>
                </li>
              </ul>
            </div>

            <div className="signin-aside-foot">
              <Icon name="shield" size={14} />
              <span>Authorized Suraasa staff only · Activity and field changes are logged</span>
            </div>
          </SignInPitchMotion>

          <SignInBoxMotion>
            <div className="signin-head">
              <h1>Sign in to Rev Hub</h1>
              <p>Use your Suraasa Google Workspace account or the email and password a CRM admin gave you.</p>
            </div>

            {message && <div className="alert alert-danger" role="alert"><span>{message}</span></div>}

            <SignInButton />

            <div className="or-divider" role="separator"><span>or continue with email</span></div>

            <PasswordSignIn />

            <div className="signin-trust">
              <Icon name="shield" size={14} />
              <span>Only accounts added by a CRM admin can sign in. Need access? Contact your team admin.</span>
            </div>
          </SignInBoxMotion>
        </div>
      </main>
    </SignInMotionRoot>
  );
}
