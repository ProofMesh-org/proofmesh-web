import { useSearchParams } from 'react-router-dom';
import type { TaskScope } from '@/api/types';
import { TOPICS, readTaskScope, setTaskScope } from '@/core/taskCatalogue';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';

export function TaskScopeBar({
  monitor = false,
  onChange,
  onScopeChange,
}: {
  monitor?: boolean;
  onChange?: () => void;
  onScopeChange?: (scope: TaskScope) => void;
}) {
  const [params, setParams] = useSearchParams();
  const scope = readTaskScope(params);
  const topicsRef = useSlidingIndicator<HTMLDivElement>(`${monitor ? 'm' : 'w'}:${scope.topic ?? ''}`);
  function change(patch: TaskScope) {
    const nextScope: TaskScope = { ...scope, ...patch };
    if (onScopeChange) {
      onScopeChange(nextScope);
    } else {
      setParams(setTaskScope(params, nextScope), { replace: true });
    }
    onChange?.();
  }
  return (
    <div className="stack" data-gap="sm" style={{ marginBottom: 14 }}>
      <div ref={topicsRef} className={`${monitor ? 'filter-pills' : 'wb-pills'} sliding-tabs`} role="group" aria-label="按专题筛选任务">
        <span className="sliding-indicator" aria-hidden="true" />
        {([['', '全部专题'], ...TOPICS] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={monitor ? 'filter-pill' : 'wb-pill'}
            aria-pressed={id === (scope.topic ?? '')}
            onClick={() => change({ topic: id || undefined })}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="cluster">
        <label className="cluster" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={Boolean(scope.include_internal)}
            onChange={(event) => change({ include_internal: event.target.checked })}
          />
          显示内部拆洞子题
        </label>
        <label className="cluster" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={Boolean(scope.include_archived)}
            onChange={(event) => change({ include_archived: event.target.checked })}
          />
          显示已移出目录的历史题
        </label>
      </div>
    </div>
  );
}
