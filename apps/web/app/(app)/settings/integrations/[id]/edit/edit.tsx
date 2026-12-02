'use client';
import { useEffect, useState } from 'react';
import { Alert, Card, Skeleton } from '@/components/ui';
import { api } from '@/lib/client';
import type { Integration } from '@/lib/integrations';
import { ApiWizard } from '../../api-wizard';
import { ReceiveWizard } from '../../receive-wizard';
import { WebhookWizard } from '../../webhook-wizard';

/** Opens the wizard that matches the integration's kind. */
export function EditIntegration({ id }: { id: string }) {
  const [kind, setKind] = useState<Integration['kind'] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<Integration>('GET', `/integrations/${id}`).then((x) => setKind(x.kind)).catch((e) => setError((e as Error).message)); }, [id]);
  if (kind === 'webhook_in') return <ReceiveWizard id={id} />;
  if (kind === 'api') return <ApiWizard id={id} />;
  if (kind) return <WebhookWizard id={id} />;
  return <Card>{error ? <Alert>{error}</Alert> : <div className="stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={36} />)}</div>}</Card>;
}
