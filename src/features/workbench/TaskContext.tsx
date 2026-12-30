import { useState } from 'react';
import { errorMessage } from '@/api/client';
import { reads } from '@/api/endpoints';
import type { TreeOverview } from '@/api/taskTree';
import type { TaskDetail } from '@/api/types';
import { LeanCode } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { downloadLeanFile } from './utils';

export function TaskContext({ task }: { task: TaskDetail | TreeOverview }) {
  const { client, authEpoch } = useSessionAccess();
  const [expanded, setExpanded] = useState(false);
  const paged = 'root' in task;
  const context = useQuery({
    key: paged ? JSON.stringify([task.task_id, authEpoch, task.server_time]) : null,
    enabled: expanded,
    fetcher: (signal) => reads.taskTree(client, task.task_id, signal, true),
  });
  const data = paged ? context.data : task;
  if (!paged && !task.frozen_statement && !task.shared_prelude) return null;
  const baseName = task.task_id.replace(/[^A-Za-z0-9._-]+/g, '_');
  return (
    <details className="wb-disclosure" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>查看根冻结命题与共享前置代码</summary>
      {expanded ? (
        <div className="stack" style={{ marginTop: 12 }}>
          {context.error ? (
            <div role="alert">
              读取任务上下文失败：{errorMessage(context.error)}
              <button type="button" className="button button-small" onClick={context.refresh}>重试</button>
            </div>
          ) : context.loading ? <span className="hint">正在读取任务上下文…</span> : null}
          {paged && data?.imports?.length ? <span className="hint wb-mono">导入：{data.imports.join(', ')}</span> : null}
          {data?.frozen_statement ? (
            <LeanCode
              code={data.frozen_statement}
              title="根冻结命题"
              maxHeight={200}
              expandable
              onDownload={() => downloadLeanFile(`${baseName}-frozen.lean`, data.frozen_statement!)}
              downloadLabel="下载冻结命题 (.lean)"
            />
          ) : null}
          {data?.shared_prelude ? (
            <LeanCode
              code={data.shared_prelude}
              title="共享前置代码"
              maxHeight={200}
              expandable
              onDownload={() => downloadLeanFile(`${baseName}-prelude.lean`, data.shared_prelude!)}
              downloadLabel="下载前置代码 (.lean)"
            />
          ) : null}
        </div>
      ) : null}
    </details>
  );
}
