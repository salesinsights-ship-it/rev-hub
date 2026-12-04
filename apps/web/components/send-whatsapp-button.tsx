'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client';
import { Button, useFeedback } from './ui';

/** "Send WhatsApp" for selected contacts (or every contact matching the filters): makes a draft send and opens it. */
export function SendWhatsAppButton({ target, size = 'sm', variant = 'secondary', label = 'Send WhatsApp' }: { target: Record<string, unknown>; size?: 'sm' | 'md'; variant?: 'primary' | 'secondary'; label?: string }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  return (
    <Button size={size} variant={variant} icon="chat" loading={busy} onClick={async () => {
      setBusy(true);
      try { const b = await api<{ id: string }>('POST', '/whatsapp/batches', target); router.push(`/whatsapp/send/${b.id}`); }
      catch (e) { toast((e as Error).message, 'danger'); setBusy(false); }
    }}>{label}</Button>
  );
}
