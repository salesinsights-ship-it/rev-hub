'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Button, useFeedback } from './ui';

/** "Send email" for selected contacts (or every contact matching the filters): makes a draft send and opens it. */
export function SendEmailButton({ target, size = 'sm', variant = 'primary', label = 'Send email' }: { target: Record<string, unknown>; size?: 'sm' | 'md'; variant?: 'primary' | 'secondary'; label?: string }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  return (
    <Button size={size} variant={variant} icon="mail" loading={busy} onClick={async () => {
      setBusy(true);
      try { const b = await api<{ id: string }>('POST', '/email/batches', target); router.push(`/email/send/${b.id}`); }
      catch (e) { toast((e as Error).message, 'danger'); setBusy(false); }
    }}>{label}</Button>
  );
}
