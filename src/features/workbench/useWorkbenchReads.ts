import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { matchesTaskScope, readTaskScope } from '@/core/taskCatalogue';
import { reads } from '@/api/endpoints';
import type { EditorIndex } from '@/api/taskTree';
import type { NodeDetail, TaskDetail, TaskSwitcherChoice } from '@/api/types';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { applyObservedNodeDetail } from './utils';
import { withObservedLock, type ObservedLock, type WorkbenchTree } from './observedLocks';

/** `nodes` is reserved for the complete editor list, never the current branch page. */
type WorkbenchTask = TaskDetail & { tree?: WorkbenchTree };

function projectEditor(index: EditorIndex, taskId: string): Pick<TaskDetail,
  'task_id' | 'nodes' | 'pending_proposals' | 'server_time'> {
  const ids = new Set<string>();
  if (index?.task_id !== taskId || !Array.isArray(index.nodes) ||
      (index.server_time != null && !Number.isFinite(index.server_time)) ||
      (index.pending_proposals != null && !Array.isArray(index.pending_proposals))) {
    throw new Error('节点索引与当前任务不匹配。');
  }
  const nodes = index.nodes.map((row) => {
    if (!row || typeof row.node_id !== 'string' || !row.node_id || ids.has(row.node_id) ||
        !Number.isSafeInteger(row.version) || row.version < 0 || typeof row.status !== 'string' ||
        !row.status || row.status === 'PRUNED' ||
        (row.dispatch_paused != null && typeof row.dispatch_paused !== 'boolean')) {
      throw new Error('节点索引包含缺失、重复或无效的节点。');
    }
    ids.add(row.node_id);
    const { node_id, version, status, dispatch_paused } = row;
    // Explicit projection: no extra task or lease fields may leak through
    // from an ignored view parameter or a different response shape.
    return {
      node_id, version, status, dispatch_paused,
      parent_node_id: null, statement: '', depends_on: [],
      ...(status === 'LEASED' && {
        claimed_by: row.claimed_by, lease_epoch: row.lease_epoch, lease_expires_at: row.lease_expires_at,
        draft_lease_matches: row.draft_lease_matches === true &&
          typeof row.claimed_by === 'string' && !!row.claimed_by &&
          Number.isSafeInteger(row.lease_epoch) && Number.isFinite(row.lease_expires_at),
      }),
    };
  });
  return { task_id: taskId, nodes, pending_proposals: index.pending_proposals, server_time: index.server_time };
}

export function useWorkbenchReads(taskId: string | undefined, enabled: boolean, needsNodes: boolean) {
  const { bootstrap, client, authEpoch, memberId, refreshBootstrap } = useSessionAccess();
  const paged = bootstrap.task_tree_pages === true;
  const compact = paged && bootstrap.task_editor_index === true;
  const lightSwitcher = Boolean(taskId) && paged && bootstrap.task_switcher === true;
  const choiceScope = JSON.stringify([authEpoch, memberId]);
  const catalogCapabilityKey = JSON.stringify([authEpoch, memberId, bootstrap.version ?? '', bootstrap.task_catalog_scope]);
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
  const [params] = useSearchParams();
  const directory = taskId ? {} : readTaskScope(params);
  const tasksQuery = useQuery({
    clearOnAccessError: true,
    key: enabled ? JSON.stringify(['wb-tasks', authEpoch, memberId, directory]) : null,
    enabled: showDirectory && (!taskId || !lightSwitcher),
    clearDataOnUnauthorized: true,
    fetcher: async (signal) => {
      const rows = await reads.tasks(client, signal, directory);
      return rows.filter((task) => matchesTaskScope(task, directory));
    },
  });
  const needsLightSwitcher = !tasksQuery.data || switcherRefreshAt > tasksQuery.updatedAt;
  const switcherOnlyQuery = useQuery({
    clearOnAccessError: true,
    key: enabled && lightSwitcher ? `wb-switcher:${choiceScope}` : null,
    enabled: showDirectory && lightSwitcher && needsLightSwitcher,
    fetcher: async (signal) => {
      const choices = await reads.taskSwitcher(client, signal);
      if (!Array.isArray(choices) || choices.some((row) => typeof row?.task_id !== 'string' || !row.task_id ||
          typeof row.module_name !== 'string') || new Set(choices.map(row => row.task_id)).size !== choices.length) {
        throw new Error('任务切换列表不完整或重复。');
      }
      return choices;
    },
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
  const switcherDenied = switcherQuery.error instanceof ApiError &&
    (switcherQuery.error.unauthorized || switcherQuery.error.status === 404);
  const switcherChoices: TaskSwitcherChoice[] = switcherDenied ? [] : preferLightSwitcher
    ? switcherOnlyQuery.data!
    : (tasksQuery.data ?? switcherOnlyQuery.data ?? []);

  const overview = useQuery({
    key: paged && scope ? `wb-overview:${scope}` : null,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      const data = await reads.taskTree(client, taskId!, signal);
      if (data?.task_id !== taskId || !('root' in data) || !Number.isSafeInteger(data.counts?.ALL)
          || !Number.isSafeInteger(data.total_leaves) || !Number.isSafeInteger(data.verified_leaves)) {
        throw new Error('任务概览不完整或与当前任务不匹配。');
      }
      return data;
    },
  });
  // A denied overview invalidates both editor snapshots, including any
  // still in flight. A retry must obtain a fresh editor before enabling writes.
  const overviewDenied = overview.error instanceof ApiError && (overview.error.unauthorized || overview.error.status === 404);
  const editorScope = overviewDenied ? null : scope;
  // Fetch the index alongside the overview. The index is never promoted to
  // an authoritative task header, even when it arrives first.
  const index = useQuery<ReturnType<typeof projectEditor> | null>({
    key: editorScope && compact ? `wb-editor:${editorScope}` : null,
    enabled: needsNodes,
    clearOnAccessError: true,
    fetcher: async (signal) => projectEditor(await reads.taskEditor(client, taskId!, signal), taskId!),
  });
  const summary = useQuery<TaskDetail | null>({
    key: editorScope && !compact ? `wb-summary:${editorScope}` : null,
    enabled: !paged || needsNodes,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      const current = await reads.taskSummary(client, taskId!, signal);
      if (current?.task_id !== taskId || !Array.isArray(current.nodes)) {
        throw new Error('任务摘要与当前任务不匹配。');
      }
      return current;
    },
  });
  // Re-counting the task after a local replan must not re-fetch sibling pages.
  const [treeRevision, bumpRevision] = useReducer((revision: number) => revision + 1, 0);
  const tree = overview.data;
  const editorQuery = compact ? index : summary;
  const editor = editorQuery.data;
  // On re-entry the cached editor is still mounted, but useQuery does not
  // set loading until its effect runs. Do not read a stale target first.
  const previouslyVisible = useRef(needsNodes);
  const editorLoading = editorQuery.loading || (paged && needsNodes && !previouslyVisible.current);
  useLayoutEffect(() => { previouslyVisible.current = needsNodes; }, [needsNodes]);
  const snapshot = useMemo<WorkbenchTask | null>(() => {
    if (!paged) return summary.data;
    if (!tree) return null;
    return {
      ...editor, ...tree, tree, nodes: editor?.nodes ?? [],
      server_time: tree.server_time != null && editor?.server_time != null
        ? Math.max(tree.server_time, editor.server_time) : tree.server_time ?? editor?.server_time,
    };
  }, [paged, editor, tree, summary.data]);

  function refresh() {
    if (paged) {
      bumpRevision();
      overview.refresh();
    }
    if (!paged || needsNodes) editorQuery.refresh();
  }

  // A policy save is authoritative even if both post-save reads fail. Patch
  // both snapshots, keeping the overview free of the editor's node list.
  function mutate(update: (current: TaskDetail | null) => TaskDetail) {
    if (!compact) summary.mutate(update);
    if (tree) overview.mutate((current) => {
      const before = current ?? tree;
      const { nodes: _nodes, ...updated } = update({ ...before, nodes: [] });
      return { ...before, ...updated, counts: before.counts };
    });
  }

  // A path detail can precede the first editor read. Keep its lock apart
  // from either kind of index so a delayed OPEN / LEASED cannot erase it.
  const [observed, setObserved] = useState(() => ({ scope, locks: new Map<string, ObservedLock>() }));
  if (observed.scope !== scope) setObserved({ scope, locks: new Map() });
  const data = useMemo(() => {
    if (!snapshot || observed.scope !== scope || !observed.locks.size) return snapshot;
    const nodes = snapshot.nodes.map((node) => withObservedLock(node, observed.locks));
    const tree = snapshot.tree && { ...snapshot.tree, observedLocks: observed.locks };
    return { ...snapshot, tree, nodes };
  }, [snapshot, observed, scope]);
  const editorRef = useRef(snapshot);
  editorRef.current = snapshot;
  const observeNodeDetail = useCallback((detail: NodeDetail) => {
    if (!scope || detail.task_id !== taskId || !Number.isSafeInteger(detail.version) ||
        !detail.status || detail.status === 'PRUNED') return;
    setObserved((before) => {
      if (before.scope !== scope) return before;
      const previous = before.locks.get(detail.node_id);
      const locked = detail.status === 'VERIFYING' || detail.status === 'STAGED';
      if (previous && previous.version > detail.version) return before;
      if (locked ? previous?.version === detail.version && previous.status === detail.status : !previous) return before;
      const locks = new Map(before.locks);
      if (detail.status === 'VERIFYING' || detail.status === 'STAGED') {
        locks.set(detail.node_id, { status: detail.status, version: detail.version });
      } else {
        locks.delete(detail.node_id);
      }
      return { scope, locks };
    });
    const current = editorRef.current;
    if (!current || current.task_id !== detail.task_id) return;
    if (applyObservedNodeDetail(current, detail) === current) return;
    if (compact) {
      index.mutate((latest) => {
        if (!latest) return null;
        const updated = applyObservedNodeDetail({ ...current, nodes: latest.nodes }, detail);
        return { ...latest, nodes: updated.nodes };
      });
      return;
    }
    summary.mutate((latest) =>
      latest ? applyObservedNodeDetail(latest, detail) : null,
    );
  }, [scope, taskId, compact, summary.mutate, index.mutate]);

  const taskQuery = { ...(paged ? overview : summary), data, refresh, mutate };
  return {
    editorLoading,
    // Successful useQuery stamps are non-negative. During revalidation an
    // earlier lease is still displayable but cannot authorize a new action.
    editorUpdatedAt: editorQuery.error || editorLoading ? -1 : editorQuery.updatedAt,
    tasksQuery, switcherQuery, switcherChoices,
    taskQuery, treeRevision, refreshOverview: overview.refresh, observeNodeDetail,
    pagedCatalog, disablePagedCatalog,
    showDirectory, openSwitcher: () => setSwitcher(scope),
    waitingForNodes: paged && needsNodes && !editor,
    nodeListError: paged && needsNodes ? editorQuery.error : null,
  };
}
