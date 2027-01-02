import { useEffect, useEffectEvent, useState } from 'react';
import { ApiError } from '@/api/client';
import { reads } from '@/api/endpoints';
import type { TreePage, TreeScope } from '@/api/taskTree';
import { useSessionAccess } from '@/core/session';

interface PageView {
  page: TreePage;
  parent?: string;
  history: string[];
  revision: string;
  reset: boolean;
}

export interface BranchMemory {
  expanded: Map<string, boolean>;
  pages: Map<string, PageView>;
  activePages: Map<string, string>;
}

// A revision or collapse can replace the pager during a Retry-After window.
// Share cooldowns only among occurrences of this task's same logical page scope.
const cooldowns = new WeakMap<BranchMemory['pages'], Map<string, ApiError>>();

/** Only a mounted, expanded branch (or the active search) has a request.
 * Keep one successful page per occurrence, not all pages or a global node index.
 * A shared child can be open independently under two different parents. */
export function useTreePage(
  taskId: string,
  revision: string,
  scope: TreeScope,
  pages: BranchMemory['pages'],
  invalidate: () => void,
  branch?: string,
) {
  const { client } = useSessionAccess();
  // A hidden page invalidated by a replan may keep its cursor history, but
  // must not reintroduce pruned children when this component remounts.
  const prior = branch ? pages.get(branch) : undefined;
  const [view, setView] = useState(() => prior?.revision === revision ? prior : undefined);
  const [requested, setRequested] = useState<{ history: string[]; refresh: boolean } | null>(() =>
    prior && prior.revision !== revision ? { history: prior.history, refresh: false } : null,
  );
  const request = (history: string[], refresh = false) => setRequested({ history, refresh });
  const notify = useEffectEvent(invalidate);
  const [error, setError] = useState<Error | null>(null);
  const [concealed, setConcealed] = useState(false);
  const pending = requested !== null || view?.revision !== revision;

  useEffect(() => {
    if (!pending) return;
    const readScope = JSON.stringify([taskId, scope.parent_node_id, scope.q, scope.status]);
    const blocked = cooldowns.get(pages)?.get(readScope);
    if (blocked && (blocked.retryAfterAt ?? 0) > Date.now()) {
      setError(blocked);
      return;
    }
    if (blocked) cooldowns.get(pages)?.delete(readScope);
    const controller = new AbortController();
    const { signal } = controller;
    const history = requested?.history ?? view?.history ?? [];
    const read = (after?: string) => reads.taskNodes(client, taskId, scope, after, signal);
    setError(null);

    async function load() {
      let page: TreePage;
      let reset = false;
      try {
        page = await read(history.at(-1));
      } catch (caught) {
        if (signal.aborted || !history.length || !(caught instanceof ApiError)
            || (caught.status !== 409 && caught.status !== 400)) throw caught;
        // A stale anchor invalidates just this branch's cursor stack.
        page = await read();
        reset = true;
      }
      if (signal.aborted) return;
      if (page?.task_id !== taskId || !Array.isArray(page.items) || page.items.length > 50 ||
          page.items.some(row => !row || typeof row.node_id !== 'string' || !row.node_id ||
            (scope.parent_node_id && !row.is_shared && row.parent_node_id !== scope.parent_node_id)) ||
          new Set(page.items.map(row => row.node_id)).size !== page.items.length) {
        throw new Error('节点列表与当前任务或分支不匹配。');
      }
      const cursor = page.next_cursor;
      if (cursor !== null && (typeof cursor !== 'string' || !cursor || cursor.length > 4096 ||
          !page.items.length || (!reset && history.includes(cursor)))) {
        throw new Error('分页位置无效或重复，请刷新。');
      }
      setConcealed(false);
      const next = { revision, page, parent: scope.parent_node_id, history: reset ? [] : history, reset };
      if (branch) pages.set(branch, next);
      setView(next);
      setRequested(null);
      // A mounted window reloading because its revision changed is already
      // part of a refresh. Recover its own cursor without sending the same
      // invalidation back to the other occurrences of a shared subtree.
      if (requested && (reset || requested.refresh)) notify();
    }

    void load().catch((caught) => {
      if (signal.aborted) return;
      setError(caught instanceof Error ? caught : new Error(String(caught)));
      if (caught instanceof ApiError && caught.rateLimited && (caught.retryAfterAt ?? 0) > Date.now()) {
        const limits = cooldowns.get(pages) ?? new Map<string, ApiError>();
        for (const [key, prior] of limits) {
          if ((prior.retryAfterAt ?? 0) <= Date.now()) limits.delete(key);
        }
        if ((limits.get(readScope)?.retryAfterAt ?? 0) < caught.retryAfterAt!) limits.set(readScope, caught);
        cooldowns.set(pages, limits);
      }
      if (caught instanceof ApiError && [401, 403, 404].includes(caught.status)) {
        // A permission failure is not a transient refresh. Do not restore
        // permission-dependent rows from memory on collapse/reopen or retry.
        setConcealed(true);
        if (caught.status !== 404) pages.clear();
        else if (branch) {
          pages.delete(branch);
          notify();
        }
      }
    });
    return () => controller.abort();
  }, [client, taskId, revision, scope, branch, pages, pending, requested, view]);

  return {
    // A parent revalidation keeps the committed rows mounted. Unchanged
    // siblings keep their scroll anchor and any requests already in flight.
    view: concealed ? undefined : view,
    loading: pending && !error,
    error,
    retry: () => request(requested?.history ?? view?.history ?? [], requested?.refresh),
    request,
  };
}
