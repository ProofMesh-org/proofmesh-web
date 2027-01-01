import { useCallback, useMemo, useReducer, useRef, useState } from 'react';
import { reads } from '@/api/endpoints';
import type { TreeOverview } from '@/api/taskTree';
import type { NodeDetail, TaskDetail, TaskSwitcherChoice } from '@/api/types';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { applyObservedNodeDetail } from './utils';

/** `nodes` is reserved for the complete editor list, never the current branch page. */
type WorkbenchTask = TaskDetail & { tree?: TreeOverview };

export function useWorkbenchReads(taskId: string | undefined, enabled: boolean, needsNodes: boolean) {
  const { bootstrap, client, authEpoch, memberId, refreshBootstrap } = useSessionAccess();
  const paged = bootstrap.task_tree_pages === true;
  const editorIndex = paged && bootstrap.task_editor_index === true;
  const lightSwitcher = Boolean(taskId) && paged && bootstrap.task_switcher === true;
  const catalogCapabilityKey = `${authEpoch}:${bootstrap.version ?? ''}`;
  const [catalogFallbackKey, setCatalogFallbackKey] = useState<string | null>(null);
  const pagedCatalog =
    bootstrap.task_catalog_pages === true && catalogFallbackKey !== catalogCapabilityKey;
  const disablePagedCatalog = useCallback(() => {
    setCatalogFallbackKey(catalogCapabilityKey);
    void refreshBootstrap().catch(() => undefined);
  }, [catalogCapabilityKey, refreshBootstrap]);
  const scope = enabled && taskId ? JSON.stringify([taskId, authEpoch, memberId, paged]) : null;
  const [switcher, setSwitcher] = useState<string | null>(null);
  const [switcherRefreshAt, setSwitcherRefreshAt] = useState(0);
  const showDirectory = !taskId ? !pagedCatalog : (!paged || switcher === scope);
  const tasksQuery = useQuery({
    key: enabled ? `wb-tasks:${authEpoch}` : null,
    enabled: showDirectory && (!taskId || !lightSwitcher),
    fetcher: (signal) => reads.tasks(client, signal),
  });
  const needsLightSwitcher = !tasksQuery.data || switcherRefreshAt > tasksQuery.updatedAt;
  const switcherOnlyQuery = useQuery({
    key: enabled && lightSwitcher ? `wb-switcher:${authEpoch}` : null,
    enabled: showDirectory && lightSwitcher && needsLightSwitcher,
    fetcher: (signal) => reads.taskSwitcher(client, signal),
  });
  const refreshSwitcher = useCallback(() => {
    if (lightSwitcher) {
      setSwitcherRefreshAt(Math.max(performance.now(), tasksQuery.updatedAt + 1));
      switcherOnlyQuery.refresh();
    } else {
      tasksQuery.refresh();
    }
  }, [lightSwitcher, tasksQuery.updatedAt, tasksQuery.refresh, switcherOnlyQuery.refresh]);
  const preferLightSwitcher = Boolean(
    lightSwitcher
    && switcherOnlyQuery.data
    && (!tasksQuery.data || switcherOnlyQuery.updatedAt >= tasksQuery.updatedAt),
  );
  const activeSwitcherState = lightSwitcher && needsLightSwitcher ? switcherOnlyQuery : tasksQuery;
  const switcherQuery = { ...activeSwitcherState, refresh: refreshSwitcher };
  const switcherChoices: TaskSwitcherChoice[] = preferLightSwitcher
    ? switcherOnlyQuery.data!
    : (tasksQuery.data ?? switcherOnlyQuery.data ?? []);

  // Editors stay mounted to preserve drafts, but only a visible editor may
  // request the complete list on a paged Host.
  const summary = useQuery({
    key: scope ? `${scope}:${editorIndex ? 'editor' : 'summary'}` : null,
    enabled: !paged || needsNodes,
    fetcher: (signal) =>
      editorIndex ? reads.taskEditor(client, taskId!, signal) : reads.taskSummary(client, taskId!, signal),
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

  const editorRef = useRef(editor);
  editorRef.current = editor;

  // Propagate a fresher node detail (e.g. a newly acquired VERIFYING lock) into the
  // cached task summary so ProofTreeRow and DraftVerifyTab stay in sync across tabs.
  const observeNodeDetail = useCallback((detail: NodeDetail) => {
    const current = editorRef.current;
    if (!current || current.task_id !== detail.task_id) return;
    if (applyObservedNodeDetail(current, detail) === current) return;
    summary.mutate((latest) =>
      latest ? applyObservedNodeDetail(latest, detail) : (latest as unknown as TaskDetail),
    );
  }, [summary.mutate]);

  const taskQuery = { ...(paged ? overview : summary), data, refresh, mutate };
  return {
    tasksQuery, switcherQuery, switcherChoices,
    taskQuery, treeRevision, refreshOverview: overview.refresh, observeNodeDetail,
    pagedCatalog, disablePagedCatalog,
    showDirectory, openSwitcher: () => setSwitcher(scope),
    waitingForNodes: paged && needsNodes && !editor,
    nodeListError: paged && needsNodes ? summary.error : null,
  };
}
