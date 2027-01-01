import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useSessionAccess, type SessionAccess } from '@/core/session';
import { directorySearch, encodeDirectoryFilters, readDirectoryFilters, type DirectoryFilters } from './directoryFilters';

interface DirectoryView {
  query: string;
  anchor?: { taskId: string; top: number };
}

// History carries only a router key and canonical public filters. A reload or a
// different reader can still use the public link, but cannot recover private text.
const sessions = new WeakMap<SessionAccess['client'], { scope: string; views: Map<string, DirectoryView> }>();

export function useDirectoryOrigin() {
  const { taskId } = useParams();
  const { key, search, state } = useLocation();
  const source = state?.workbenchDirectory;
  const originKey = taskId ? source?.key : key;
  const originSearch = taskId ? source?.search : search;
  return useMemo(() => {
    if (typeof originKey !== 'string' || !/^[a-z0-9]{1,16}$/.test(originKey) || typeof originSearch !== 'string') {
      return { directorySearch: '', directoryState: undefined };
    }
    const safe = directorySearch(new URLSearchParams(originSearch));
    return {
      directorySearch: safe,
      directoryState: { workbenchDirectory: { key: originKey, search: safe } },
    };
  }, [originKey, originSearch]);
}

export function useDirectoryView() {
  const { client, memberId, authEpoch } = useSessionAccess();
  const scope = JSON.stringify([memberId, authEpoch]);
  const location = useLocation();
  const navigate = useNavigate();
  const { directoryState } = useDirectoryOrigin();
  const { key, search, state } = location;
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const filters = readDirectoryFilters(params);
  const views = useMemo(() => {
    const session = sessions.get(client);
    return session?.scope === scope ? session.views : new Map<string, DirectoryView>();
  }, [client, scope]);
  useEffect(() => {
    sessions.set(client, { scope, views });
  }, [client, scope, views]);

  const initial = useMemo<DirectoryView>(() => {
    // Accept old /workbench?q= bookmarks once. The canonical URL drops q.
    if (params.has('q')) return { query: params.get('q') ?? '' };
    const saved = views.get(key) ?? views.get(state?.workbenchDirectory?.key);
    return { query: saved?.query ?? '', anchor: saved?.anchor };
  }, [views, key, state, params]);
  const [edit, setEdit] = useState<{ initial: DirectoryView; query: string }>();
  const view: DirectoryView = edit?.initial === initial ? edit : initial;

  const remember = useCallback((value: DirectoryView) => {
    views.delete(key);
    views.set(key, { query: value.query, anchor: value.anchor });
    if (views.size > 32) views.delete(views.keys().next().value!);
  }, [views, key]);

  // A manual return or a filter replacement has a fresh location key. Copy
  // its view so subsequent visits (including creation via the modal) are independent.
  useEffect(() => {
    if (!views.has(key) && (initial.query || initial.anchor)) remember(initial);
  }, [initial, key, views, remember]);

  const replace = useCallback((next: string, value: DirectoryView) => {
    remember(value);
    if (next !== search) {
      navigate({ pathname: '/workbench', search: next }, { replace: true, state: directoryState });
    }
  }, [remember, search, navigate, directoryState]);

  const clearAnchor = useCallback(() => setEdit({ initial, query: initial.query }), [initial]);

  function setFilter(patch: Partial<DirectoryFilters> & { q?: string }) {
    const query = patch.q ?? view.query;
    const next = encodeDirectoryFilters({ ...filters, page: 1, ...patch });
    // Change the search and page together. Applying the new query while the old
    // page is still active can trigger an unwanted clamp to the last result page.
    if (next === search) setEdit({ initial, query });
    replace(next, { query });
  }

  function openTask(event: MouseEvent<HTMLAnchorElement>, taskId: string) {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    remember({ query: view.query, anchor: { taskId, top: event.currentTarget.getBoundingClientRect().top } });
  }

  return { filters, view, directoryState, setFilter, openTask, replace, search, clearAnchor };
}

export function useDirectoryRestore(
  directory: ReturnType<typeof useDirectoryView>,
  page: number,
  waiting: boolean,
  pageSize: number,
) {
  const { view, filters, replace, search, clearAnchor } = directory;
  const heading = useRef<HTMLHeadingElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const canonical = encodeDirectoryFilters({ ...filters, page, pageSize });
  useEffect(() => {
    if (canonical !== search) replace(canonical, view);
  }, [canonical, search, view, replace]);

  useEffect(() => {
    const { anchor } = view;
    if (!anchor || canonical !== search) return;
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      clearAnchor();
    };
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    for (const type of events) window.addEventListener(type, cancel, { passive: true });
    // Wait for the lazy list and the shell's initial navigation scroll. Preserve
    // the row's position in the viewport even after a re-sort or width change.
    const frame = waiting ? null : window.requestAnimationFrame(() => {
      if (cancelled) return;
      window.dispatchEvent(new Event('proofmesh:directory-restored'));
      const target = link.current;
      (target ?? heading.current)?.focus({ preventScroll: true });
      const offset = anchor.top < 0 || anchor.top >= window.innerHeight ? window.innerHeight / 3 : anchor.top;
      const top = target ? window.scrollY + target.getBoundingClientRect().top - offset : 0;
      window.scrollTo(0, Math.max(0, top));
      clearAnchor();
    });
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      for (const type of events) window.removeEventListener(type, cancel);
    };
  }, [view, waiting, canonical, search, clearAnchor]);
  return { heading, link };
}
