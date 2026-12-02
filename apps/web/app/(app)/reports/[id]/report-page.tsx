'use client';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ReportBuilder, type SavedReport } from '@/components/reports/builder';
import { ButtonLink, Card, EmptyState, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/client';

/** /reports/new (optionally ?template=…) or /reports/<id>. */
export function ReportPage({ id }: { id: string }) {
  const sp = useSearchParams();
  const [report, setReport] = useState<SavedReport | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (id === 'new') return;
    setReport(null); setError('');
    api<SavedReport>('GET', `/reports/${id}`).then(setReport).catch((e) => setError(e instanceof ApiError && e.status === 404 ? 'This report does not exist, or it is not shared with you.' : (e as Error).message));
  }, [id]);
  if (id === 'new') return <ReportBuilder key={`new-${sp.get('template') ?? ''}`} report={null} template={sp.get('template')} />;
  if (error) return <Card><EmptyState icon="board" title="Can't open this report" action={<ButtonLink href="/reports">Back to reports</ButtonLink>}>{error}</EmptyState></Card>;
  if (!report) return <div className="stack" aria-busy="true"><Skeleton width={120} height={12} /><Skeleton width="40%" height={26} /><Card><div className="stack-sm">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} height={18} />)}</div></Card></div>;
  return <ReportBuilder key={report.id + report.updatedAt} report={report} />;
}
