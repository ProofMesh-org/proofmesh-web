import { useMemo, useReducer, useState } from 'react';
import { reads } from '@/api/endpoints';
import type { TreeOverview } from '@/api/taskTree';
import type { TaskDetail } from '@/api/types';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';

/** `nodes` is reserved for the complete editor list, never the current branch page. */
type WorkbenchTask = TaskDetail & { tree?: TreeOverview };

export function useWorkbenchReads(taskId: string | undefined, enabled: boolean, needsNodes: boolean) {
  const { bootstrap, client, authEpoch, memberId } = useSessionAccess();
  const paged = bootstrap.task_tree_pages === true;
  const scope = enabled && taskId ? JSON.stringify([taskId, authEpoch, memberId, paged]) : null;
  const [switcher, setSwitcher] = useState<string | null>(null);
  const showDirectory = !paged || !taskId || switcher === scope;
  const tasksQuery = useQuery({
    key: enabled ? `wb-tasks:${authEpoch}` : null,
    enabled: showDirectory,
    fetcher: (signal) => reads.tasks(client, signal),
  });

  // Editors stay mounted to preserve drafts, but only a visible editor may
  // request the complete list on a paged Host.
  const summary = useQuery({
    key: scope,
    enabled: !paged || needsNodes,
    fetcher: (signal) => reads.taskSummary(client, taskId!, signal),
  });
  const overview = useQuery({
    key: paged ? scope : null,
    fetcher: async (signal) => {
      const data = await reads.taskTree(client, taskId!, signal);
      if (data?.task_id !== taskId || !('root' in data) || !Number.isSafeInteger(data.counts?.ALL)
          || !Number.isSafeInteger(data.total_leaves) || !Number.isSafeInteger(data.verified_leaves)) {
        throw new Error('任务概览不完整或与当前任务不匹配。');
      }
      return data;
    },
  });
  // Re-counting the task after a local replan must not re-fetch sibling pages.
  const [treeRevision, bumpRevision] = useReducer((revision: number) => revision + 1, 0);
  const tree = overview.data;
  const editor = summary.data?.task_id === taskId ? summary.data : null;
  const data = useMemo<WorkbenchTask | null>(() => {
    if (!paged) return editor;
    if (!tree) return null;
    return { ...editor, ...tree, tree, nodes: editor?.nodes ?? [] };
  }, [paged, editor, tree]);

  function refresh() {
    if (paged) {
      bumpRevision();
      overview.refresh();
    }
    if (!paged || needsNodes) summary.refresh();
  }

  // A policy save is authoritative even if both post-save reads fail. Patch
  // both snapshots, keeping the overview free of the editor's node list.
  function mutate(update: (current: TaskDetail | null) => TaskDetail) {
    summary.mutate(update);
    if (tree) overview.mutate((current) => {
      const before = current ?? tree;
      const { nodes: _nodes, ...updated } = update({ ...before, nodes: [] });
      return { ...before, ...updated, counts: before.counts };
    });
  }

  const taskQuery = { ...(paged ? overview : summary), data, refresh, mutate };
  return {
    tasksQuery, taskQuery, treeRevision, refreshOverview: overview.refresh,
    showDirectory, openSwitcher: () => setSwitcher(scope),
    waitingForNodes: paged && needsNodes && !editor,
    nodeListError: paged && needsNodes ? summary.error : null,
  };
}
