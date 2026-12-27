import { formatClock } from '@/core/format';
import type { QueryResult } from '@/core/hooks';

/** These endpoints have no server timestamp. Show when this read succeeded. */
export function readTime(updatedAt: number) {
  return formatClock((performance.timeOrigin + updatedAt) / 1000, true);
}

export function QueryTime({ source, query }: {
  source: string;
  query: Pick<QueryResult<unknown>, 'data' | 'updatedAt' | 'error' | 'loading' | 'refresh'>;
}) {
  if (query.data === null) return null;
  return (
    <div className="monitor-head-meta">
      <span className="card-meta">{source}读取于 {readTime(query.updatedAt)}</span>
      {query.error && (
        <span className="field-error" role="alert">
          刷新失败，显示上次数据{' '}
          <button type="button" className="text-button" disabled={query.loading} onClick={query.refresh}>
            重试读取{source}
          </button>
        </span>
      )}
    </div>
  );
}
