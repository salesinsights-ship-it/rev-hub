import { notFound } from 'next/navigation';
import { bySlug } from '@/lib/objects';
import { RecordView } from './record-view';

export default async function RecordPage({ params }: { params: Promise<{ type: string; id: string }> }) {
  const { type, id } = await params;
  if (!bySlug(type)) notFound();
  return <RecordView slug={type} id={id} />;
}
