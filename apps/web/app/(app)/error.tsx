'use client';
import { useEffect } from 'react';
import { Button, ButtonLink, Card, EmptyState } from '@/components/ui';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <Card>
      <EmptyState icon="alert" title="Something went wrong on this page"
        action={<div className="toolbar center"><Button variant="primary" onClick={reset}>Try again</Button><ButtonLink href="/">Go home</ButtonLink></div>}>
        Your data is safe. If this keeps happening, tell a CRM admin{error.digest ? ` and quote ${error.digest}` : ''}.
      </EmptyState>
    </Card>
  );
}
