import { Skeleton } from '@/components/ui';

export default function Loading() {
  return (
    <div className="stack" aria-busy="true" aria-label="Loading">
      <Skeleton width={220} height={26} />
      <div className="card"><div className="stack-sm">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} height={18} />)}</div></div>
    </div>
  );
}
