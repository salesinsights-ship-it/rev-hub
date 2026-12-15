import { ButtonLink } from '@/components/ui';

export const metadata = { title: 'Page not found · Rev Hub' };

/** Addresses outside the signed-in screens (those use app/(app)/not-found.tsx inside the sidebar layout). */
export default function NotFound() {
  return (
    <main className="signin-panel" style={{ minHeight: '100vh' }}>
      <div className="card signin-card">
        <div className="brand" style={{ display: 'flex' }}>
          <img className="brand-mark" src="/icon.png" alt="" width={28} height={28} />
          <span className="brand-name"><b>Rev Hub</b><small>by <em>Suraasa</em></small></span>
        </div>
        <div className="stack-sm">
          <h1>That page doesn&apos;t exist</h1>
          <p className="muted">Check the address, or go back to the CRM.</p>
        </div>
        <ButtonLink href="/" variant="primary">Go to Rev Hub</ButtonLink>
      </div>
    </main>
  );
}
