import { Skeleton } from '@/components/ui';

export default function Loading() {
  return (
    <div className="stack" aria-busy="true" aria-label="Loading">
      <div className="flex-between">
        <Skeleton width={220} height={26} />
        <Skeleton width={140} height={32} />
      </div>
      <div className="stat-row">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="stat"><Skeleton width="55%" height={12} /><Skeleton width="45%" height={28} /><Skeleton width="65%" height={12} /></div>
        ))}
      </div>
      <div className="card"><div className="stack-sm">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={20} />)}</div></div>
    </div>
  );
}
