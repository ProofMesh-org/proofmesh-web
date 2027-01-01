/* Sub-tab 2: Merged Proof view (GET /api/tasks/:taskId?include_proofs=1) with LeanCode + .lean download. */

import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { paths, reads } from '@/api/endpoints';
import type { TaskDetail } from '@/api/types';
import { Badge, CopyButton, LeanCode, useToast } from '@/components/ui';
import { formatClock } from '@/core/format';
import { isAbortError, useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { downloadLeanFile, taskStatusMeta } from './utils';

export interface MergedProofTabProps {
  task: TaskDetail;
}

function proofSnapshot(task: TaskDetail, full: TaskDetail) {
  if (!full || full.task_id !== task.task_id) {
    throw new Error('返回的合并证明与当前任务不匹配，请刷新任务。');
  }
  if (!Object.hasOwn(full, 'merged_source')) {
    throw new ApiError('当前身份无权查看完整合并源码', {
      status: 403,
      path: paths.task(task.task_id),
    });
  }
  const { merged_source: raw, merge_version: version, status, merge_error: mergeError } = full;
  if ((raw !== null && typeof raw !== 'string') || typeof status !== 'string' ||
      (mergeError != null && typeof mergeError !== 'string')) {
    throw new Error('合并证明响应格式异常，请重试。');
  }
  const expected = task.merge_version;
  // Older Hosts can omit versions entirely. Never assume that an unversioned
  // response satisfies a known positive version or relabel it from the overview.
  if ((version != null && (!Number.isSafeInteger(version) || version < 0)) ||
      (expected != null && (version ?? 0) !== expected)) {
    throw new Error('合并版本与任务概览不一致。请先点击“刷新任务”，再重试读取合并证明。');
  }
  const name = typeof full.module_name === 'string' && full.module_name.trim() ? full.module_name : full.task_id;
  return {
    source: raw && /\S/.test(raw) ? raw : null,
    fileName: `${name.replace(/[^A-Za-z0-9._-]+/g, '_')}.lean`,
    status,
    version,
    mergeError,
  };
}

export function MergedProofTab({ task }: MergedProofTabProps) {
  const { client, authEpoch, connected, memberId, hostCredential, isAdmin, isPlanner, rolesReady = true } = useSessionAccess();
  const toast = useToast();
  // An active overview can carry source from a previous merge. Only reuse a
  // completed snapshot (or an explicit removal) in its original reader scope.
  const readerKey = JSON.stringify([authEpoch, connected, memberId, hostCredential, isAdmin, isPlanner]);
  const initialReader = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (rolesReady && initialReader.current === null) initialReader.current = readerKey;
  }, [readerKey, rolesReady]);
  const hasInlineMerged = rolesReady && isPlanner && (initialReader.current === null || initialReader.current === readerKey)
    && Object.hasOwn(task, 'merged_source')
    && (task.status === 'MERGED' || task.merged_source === null);
  const [manualReloadKey, setManualReloadKey] = useState<string | null>(null);
  const currentScopeKey = JSON.stringify([task.task_id, task.merge_version, task.status, readerKey]);
  const shouldFetch = rolesReady && (!hasInlineMerged || manualReloadKey === currentScopeKey);

  const { data, error: readError, loading, refresh, updatedAt } = useQuery({
    key: shouldFetch ? `wb-merged:${currentScopeKey}` : null,
    enabled: shouldFetch,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      try {
        const full = await reads.task({
          get: (path, options) => client.get(path, { ...options, noCache: true }),
        }, task.task_id, signal);
        return proofSnapshot(task, full);
      } catch (failure) {
        // A session invalidation can abort an otherwise live request. Do not
        // fall back to the previous proof when the normal stale retries end.
        if (!signal.aborted && isAbortError(failure)) throw new Error('身份已变化，请重试读取合并证明。');
        throw failure;
      }
    },
  });

  const handleRefresh = () => {
    if (!shouldFetch) {
      setManualReloadKey(currentScopeKey);
    } else {
      refresh();
    }
  };

  let error = readError;
  let current = !loading && !error ? data : null;
  if (hasInlineMerged && !shouldFetch) {
    try {
      current = proofSnapshot(task, task);
    } catch (cause) {
      error = cause instanceof Error ? cause : new Error('合并证明响应格式异常，请重试。');
      current = null;
    }
  }
  const forbidden = error instanceof ApiError && error.unauthorized;
  const { source, status, fileName, version, mergeError } = current ?? {};
  const statusMeta = taskStatusMeta(status);

  const handleDownload = () => {
    if (!source || !fileName) return;
    try {
      downloadLeanFile(fileName, source);
      toast.show('已开始下载合并证明', { tone: 'success' });
    } catch {
      toast.show('无法触发本地下载，请使用复制按钮手动保存', { tone: 'error' });
    }
  };

  return (
    <section className="card stack" aria-label="合并证明">
      <div className="section-head">
        <div className="cluster">
          <h2>合并证明源码</h2>
          {current ? <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge> : null}
          {typeof version === 'number' && version > 0 ? (
            <Badge tone="muted">合并版本 v{version}</Badge>
          ) : null}
        </div>
        <div className="cluster">
          <button type="button" className="button button-small button-quiet" onClick={handleRefresh} disabled={loading || !rolesReady}>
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

      {loading || (!error && !current) ? (
        <div className="skeleton-card" aria-busy="true" />
      ) : forbidden ? (
        <div className="wb-callout" role="alert">
          <strong>当前身份无权查看完整合并源码</strong>
          <p className="hint">仅 Planner 或管理员可访问合并证明源码。</p>
        </div>
      ) : error ? (
        <div className="empty-state" role="alert">
          <p>读取合并证明失败：{errorMessage(error)}</p>
          {error instanceof ApiError && (error.status === 0 || error.status >= 500) && data && updatedAt > 0 ? (
            <p className="hint">
              最近成功读取于 {formatClock((performance.timeOrigin + updatedAt) / 1000)}
              {data.version ? `（v${data.version}）` : ''}，重试成功前已隐藏源码并暂停导出。
            </p>
          ) : null}
          <button type="button" className="button button-small" onClick={handleRefresh}>
            重试
          </button>
        </div>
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
