'use client';
import { Icon } from '@/components/icons';
import { hue } from '@/lib/hue';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { isMoney, slugOf, TEMPLATES, type SavedReport } from '@/components/reports/builder';
import { ReportChart, type ReportResult } from '@/components/reports/chart';
import { Alert, Badge, ButtonLink, Card, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/client';
import { OBJECTS } from '@/lib/objects';
import '@/components/reports/reports.css';

/** Saved reports as cards, each with a small live chart, plus ready-made starting points. */
export default function ReportsPage() {
  const router = useRouter();
  const [list, setList] = useState<SavedReport[] | null>(null);
  const [error, setError] = useState('');
  const load = () => api<SavedReport[]>('GET', '/reports').then(setList).catch((e) => setError((e as Error).message));
  useEffect(() => { load(); }, []);
  const mine = list?.filter((r) => r.mine) ?? [];
  const shared = list?.filter((r) => !r.mine) ?? [];
  return (
    <>
      <PageHeader title="Reports" description="Count or add up your records, grouped the way you need, over any date range. Reports always use live data, and each person only sees the records their role allows."
        actions={<ButtonLink variant="primary" icon="plus" href="/reports/new">New report</ButtonLink>} />
      {error && <Alert onRetry={() => { setError(''); load(); }}>Could not load reports: {error}</Alert>}
      {!list && !error && <div className="rp-grid">{Array.from({ length: 3 }, (_, i) => <Card key={i}><div className="stack-sm"><Skeleton width="60%" height={18} /><Skeleton width="30%" /><Skeleton height={120} /></div></Card>)}</div>}
      {list && mine.length > 0 && <Section title="Your reports" reports={mine} />}
      {list && shared.length > 0 && <Section title="Shared with everyone" reports={shared} />}
      {list && (
        <section className="stack-sm" aria-label="Start from an example">
          <h2>{list.length ? 'Start from an example' : 'No reports yet. Start from an example, or build your own.'}</h2>
          <div className="rp-templates">
            {TEMPLATES.map((t) => (
              <button key={t.id} type="button" className="rp-template" data-hue={hue(t.slug)} onClick={() => router.push(`/reports/new?template=${t.id}`)}>
                <Icon name={t.slug === 'deals' ? 'deal' : t.slug === 'leads' ? 'lead' : t.slug === 'contacts' ? 'contact' : 'board'} size={18} />
                <strong>{t.name}</strong><small>{t.hint}</small>
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function Section({ title, reports }: { title: string; reports: SavedReport[] }) {
  return (
    <section className="stack-sm" aria-label={title}>
      <h2>{title}</h2>
      <div className="rp-grid">{reports.map((r) => <ReportCard key={r.id} report={r} />)}</div>
    </section>
  );
}

function ReportCard({ report: r }: { report: SavedReport }) {
  const [result, setResult] = useState<ReportResult | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<ReportResult>('GET', `/reports/${r.id}/run`).then(setResult).catch((e) => setError((e as Error).message)); }, [r.id]);
  const o = OBJECTS.find((x) => x.slug === slugOf(r.objectType));
  return (
    <Link href={`/reports/${r.id}`} className="rp-card">
      <div className="rp-card-head"><h2>{r.name}</h2>{r.visibility === 'everyone' && <Badge tone="info">Shared</Badge>}</div>
      <div className="rp-card-meta"><span>{o?.plural}</span>{!r.mine && r.ownerName && <span>· by {r.ownerName}</span>}{r.description && <span>· {r.description}</span>}</div>
      <div className="rp-card-body">
        {error ? <p className="error">{error}</p> : !result ? <Skeleton height={120} /> : <ReportChart result={result} chart={r.definition.chart ?? 'bar'} money={isMoney(r.definition)} compact />}
      </div>
    </Link>
  );
}
