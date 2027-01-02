import { createContext, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Link, UNSAFE_DataRouterContext, useBeforeUnload, useBlocker, useParams } from 'react-router-dom';
import { Modal } from '@/components/ui';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { useSession } from '@/core/session';
import { useResearchOrigin } from './researchLists';

// Owned by a single signed-in project page. No text, credentials, decisions
// or revision data are serialized to a URL, history.state or browser storage.
type Draft = { target: string; editor: string; revision: string; value: unknown; dirty: boolean; pending?: symbol };
type Drafts = Map<string, Draft>;
type UpdateDrafts = Dispatch<SetStateAction<Drafts>>;
const DraftContext = createContext<[Drafts, UpdateDrafts] | null>(null);

function useTarget() {
  const { projectId, workId, deliveryId } = useParams();
  const base = '/projects/' + encodeURIComponent(projectId ?? '');
  if (workId) return base + '/work/' + encodeURIComponent(workId);
  if (deliveryId) return base + '/deliveries/' + encodeURIComponent(deliveryId);
  return base;
}

function discard(update: UpdateDrafts, target?: string) {
  update((items) => new Map([...items].filter(([, item]) => target && item.target !== target)));
}

/** An inaccessible source should not erase an unrelated report in this project. */
export function useResearchAccessLoss(denied: boolean, scope?: 'work' | 'delivery') {
  const update = useContext(DraftContext)?.[1];
  const target = useTarget();
  useEffect(() => {
    if (denied && update) discard(update, scope ? target : undefined);
  }, [denied, scope, target, update]);
}

export function useResearchDraft<T extends object>(editor: string, revision: string, initial: T) {
  const local = useState<Drafts>(() => new Map());
  const [items, update] = useContext(DraftContext) ?? local;
  const target = useTarget();
  const key = JSON.stringify([target, editor, revision]);
  const item = items.get(key);
  const previous = [...items.values()].filter((other) =>
    other.target === target && other.editor === editor && other.revision !== revision && other.dirty,
  ).map((other) => ({ revision: other.revision, value: other.value as T }));
  const patch = (changes: Partial<T>, dirty = true) => {
    update((current) => {
      if (current.get(key)?.pending) return current;
      const value = { ...((current.get(key)?.value as T | undefined) ?? initial), ...changes };
      return new Map(current).set(key, { target, editor, revision, value, dirty });
    });
  };
  // Keep a request locked across route changes. A late receipt may only
  // acknowledge its own input; it must never restore discarded content.
  const begin = () => {
    const request = Symbol();
    update((current) => new Map(current).set(key, {
      target, editor, revision, value: current.get(key)?.value ?? initial, dirty: true, pending: request,
    }));
    return (receipt?: T | null) => update((current) => {
      const active = current.get(key);
      if (active?.pending !== request) return current;
      const next = new Map(current);
      if (receipt === null) next.delete(key);
      else next.set(key, { ...active, value: receipt ?? active.value, pending: undefined, dirty: !receipt });
      return next;
    });
  };
  return {
    value: (item?.value as T | undefined) ?? initial, dirty: Boolean(item?.dirty), patch, begin, previous,
    pending: Boolean(item?.pending),
    forgetTarget: () => discard(update, target),
  };
}

export function ResearchDraftProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const origin = useResearchOrigin();
  const state = useState<Drafts>(() => new Map());
  const [items, update] = state;
  const target = useTarget();
  const unsaved = [...items.values()].filter((item) => item.dirty);
  const here = unsaved.some((item) => item.target === target);
  const elsewhere = [...new Set(unsaved.map((item) => item.target))].filter((path) => path !== target);
  return (
    <DraftContext.Provider value={state}>
      <ResearchLeaveGuard dirty={unsaved.length > 0} here={here} discardHere={() => discard(update, target)} />
      {children}
      {elsewhere.length > 0 && !session.healthError && !session.healthLoading && (
        <aside className="card stack" data-gap="xs" aria-label="本项目未提交草稿">
          <p>草稿只保留在本标签页。离开项目、刷新或切换账号后会清除。</p>
          {elsewhere.map((path) => (
            <Link key={path} to={path} state={origin}>返回草稿 · {decodeURIComponent(path.split('/').at(-1)!)}</Link>
          ))}
        </aside>
      )}
    </DraftContext.Provider>
  );
}

type GuardProps = { dirty: boolean; here?: boolean; discardHere?: () => void };

export function ResearchLeaveGuard({ dirty, ...props }: GuardProps) {
  useUnsavedDraftGuard(dirty);
  return dirty ? <UnloadGuard {...props} /> : null;
}

function UnloadGuard(props: Omit<GuardProps, 'dirty'>) {
  useBeforeUnload((event) => {
    event.preventDefault();
    event.returnValue = '';
  });
  return useContext(UNSAFE_DataRouterContext) ? <RouteGuard {...props} /> : null;
}

function RouteGuard({ here = true, discardHere }: Omit<GuardProps, 'dirty'>) {
  const { projectId } = useParams();
  const sameProject = (path: string) => {
    const match = /^\/projects\/([^/]+)(?:\/(?:work|deliveries)\/[^/]+)?\/?$/.exec(path);
    try {
      return Boolean(match && discardHere && decodeURIComponent(match[1]) === projectId);
    } catch {
      return false;
    }
  };
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    currentLocation.pathname !== nextLocation.pathname && (here || !sameProject(nextLocation.pathname)));
  if (blocker.state !== 'blocked') return null;
  const retain = sameProject(blocker.location.pathname);
  return (
    <Modal open size="sm" title="还有未提交的研究草稿" onClose={blocker.reset} footer={
      <>
        <button type="button" className="button" onClick={blocker.reset}>留在这里</button>
        {retain && (
          <button type="button" className="button button-primary" onClick={blocker.proceed}>保留草稿并继续</button>
        )}
        <button type="button" className="button button-danger" onClick={() => {
          if (retain) discardHere?.();
          blocker.proceed();
        }}>丢弃并离开</button>
      </>
    }>
      {retain ? (
        <p>
          可以在本标签页保留当前草稿，返回原版本继续编辑。复核时需要重新确认原文。
          <Link to={blocker.location.pathname} target="_blank" rel="noopener noreferrer" onClick={blocker.reset}>
            另开标签页查看
          </Link>
        </p>
      ) : (
        <p>离开后会清除本页保留的全部研究草稿。请先提交或自行保存需要的内容。</p>
      )}
    </Modal>
  );
}
