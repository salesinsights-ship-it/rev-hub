import { Unsubscribe } from './unsubscribe';

export const metadata = { title: 'Unsubscribe', robots: { index: false, follow: false } };

/** Public page behind the unsubscribe link in bulk emails. People who get the emails are not CRM users. */
export default async function UnsubscribePage({ searchParams }: { searchParams: Promise<{ t?: string }> }) {
  const { t } = await searchParams;
  return (
    <main className="signin">
      <div className="card signin-card">
        <Unsubscribe token={t ?? ''} />
      </div>
    </main>
  );
}
