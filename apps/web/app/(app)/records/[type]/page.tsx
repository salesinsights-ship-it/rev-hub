import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { bySlug } from '@/lib/objects';
import { RecordTable } from './record-table';

export default async function RecordsPage({ params }: { params: Promise<{ type: string }> }) {
  const { type } = await params;
  if (!bySlug(type)) notFound();
  return <Suspense><RecordTable slug={type} /></Suspense>;
}
