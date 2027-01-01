/* Sub-tab 2: Merged Proof view (GET /api/tasks/:taskId?include_proofs=1) with LeanCode + .lean download. */

import { useState } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { paths, reads } from '@/api/endpoints';
import type { TaskDetail } from '@/api/types';
import { Badge, CopyButton, LeanCode, useToast } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { downloadLeanFile, taskStatusMeta } from './utils';

export interface MergedProofTabProps {
  task: TaskDetail;
}

export function MergedProofTab({ task }: MergedProofTabProps) {
  const { client, authEpoch } = useSessionAccess();
  const toast = useToast();
  const hasInlineMerged = 'merged_source' in task;
  const [manualReloadKey, setManualReloadKey] = useState<string | null>(null);
  const currentScopeKey = `${task.task_id}:${authEpoch}`;
  const shouldFetch = !hasInlineMerged || manualReloadKey === currentScopeKey;

  const { data, error, loading, refresh } = useQuery<TaskDetail>({
    clearDataOnUnauthorized: true,
    key: shouldFetch ? `wb-merged:${currentScopeKey}` : null,
    enabled: shouldFetch,
    fetcher: async (signal) => {
      const full = await reads.task(client, task.task_id, signal);
      if (!('merged_source' in full)) {
        throw new ApiError('当前身份无权查看完整合并源码', {
          status: 403,
          path: paths.task(task.task_id),
        });
      }
      return full;
    },
  });

  const handleRefresh = () => {
    if (!shouldFetch) {
      setManualReloadKey(currentScopeKey);
    } else {
      refresh();
    }
  };

  const forbidden = error instanceof ApiError && error.status === 403;
  const authDenied = error instanceof ApiError && (error.status === 401 || error.status === 403);
  const resolvedTask = data ?? (hasInlineMerged ? task : null);
  const status = data?.status || task.status;
  const statusMeta = taskStatusMeta(status);
  const source = authDenied ? null : (resolvedTask?.merged_source ?? null);
  const mergeError = authDenied
    ? null
    : data
      ? (data.merge_error ?? null)
      : (task.merge_error ?? null);
  const fileName = `${(task.module_name || task.task_id).replace(/[^A-Za-z0-9._-]+/g, '_')}.lean`;

  const handleDownload = () => {
    if (!source) return;
    try {
      downloadLeanFile(fileName, source);
      toast.show(`已开始下载 ${fileName}`, { tone: 'success' });
    } catch {
      toast.show('无法触发本地下载，请使用复制按钮手动保存', { tone: 'error' });
    }
  };

  return (
    <section className="card stack" aria-label="合并证明">
      <div className="section-head">
        <div className="cluster">
          <h2>合并证明源码</h2>
          <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
          {typeof task.merge_version === 'number' && task.merge_version > 0 ? (
            <Badge tone="muted">合并版本 v{task.merge_version}</Badge>
          ) : null}
        </div>
        <div className="cluster">
          <button type="button" className="button button-small button-quiet" onClick={handleRefresh} disabled={loading}>
            {loading ? '读取中…' : '刷新'}
          </button>
          {source ? (
            <>
              <CopyButton text={source} label="合并证明" />
              <button type="button" className="button button-small button-primary" onClick={handleDownload}>
                下载 .lean
              </button>
            </>
          ) : null}
        </div>
      </div>

      {forbidden ? (
        <div className="wb-callout">
          <strong>当前身份无权查看完整合并源码</strong>
          <p className="hint">{errorMessage(error)}（仅 Planner 或管理员可访问合并证明源码）。</p>
        </div>
      ) : error && !source ? (
        <div className="empty-state" role="alert">
          <p>读取合并证明失败：{errorMessage(error)}</p>
          <button type="button" className="button button-small" onClick={handleRefresh}>
            重试
          </button>
        </div>
      ) : loading && !data && !source ? (
        <div className="skeleton-card" aria-busy="true" />
      ) : (
        <>
          {mergeError ? (
            <div className="wb-callout wb-callout-warn" role="alert">
              <strong>合入错误</strong>
              <pre className="wb-pre-plain">{mergeError}</pre>
            </div>
          ) : null}

          {source ? (
            <>
              {status !== 'MERGED' ? (
                <p className="hint">
                  任务当前状态为「{statusMeta.label}」，尚未最终合入；以下为当前节点的组装预览源码。
                </p>
              ) : null}
              <LeanCode code={source} title={fileName} copyLabel="合并源码" expandable />
            </>
          ) : (
            <div className="empty">
              <p>
                {status === 'MERGE_FAILED'
                  ? '该任务合入失败，尚未生成可导出的合并 Lean 文件。'
                  : status === 'MERGED'
                    ? '任务已标记为已合并，但当前未返回源码内容。'
                    : `任务当前状态为「${statusMeta.label}」，所有叶子验证完成并合入后将在此展示完整 Lean 源码。`}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
