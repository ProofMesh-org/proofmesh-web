/* Site notices (`GET /api/site-notices`).
 *
 * The notice feed is identity-dependent (anonymous visitors only receive public
 * notices), so the request identity follows the credential scope: an identity
 * flip revalidates with the new scope instead of keeping the previous scope's
 * notices. Any failure degrades to "no notices" — the bar is optional chrome.
 *
 * The bar shows every notice as a single-line row, so the full text lives on
 * the `/notices/:noticeId` detail page; both read this same feed.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { POLL_INTERVAL_MS } from '@/api/config';
import { reads } from '@/api/endpoints';
import type { SiteNotice, SiteNoticesResponse } from '@/api/types';
import { useQuery } from './hooks';
import { useSessionAccess } from './session';

export type NoticeLevel = 'info' | 'warning' | 'critical';

export const READ_NOTICES_STORAGE_KEY = 'proofmesh_read_notices_v1';
export const DISMISSED_NOTICES_STORAGE_KEY = 'proofmesh_dismissed_notices_v2';
const LEGACY_DISMISSED_STORAGE_KEY = 'proofmesh_dismissed_notices';
const NOTICE_STATE_EVENT = 'proofmesh:notice-state-change';
const NOTICE_LEVEL_WEIGHT: Record<NoticeLevel, number> = { critical: 3, warning: 2, info: 1 };

export interface NoticeReadState {
  read: string[];
  dismissed: string[];
}

const memoryRead = new Set<string>();
const memoryDismissed = new Set<string>();

/** Short level label shared by the bar pill and the detail page. */
export const NOTICE_LEVEL_LABEL: Record<NoticeLevel, string> = {
  info: '公告',
  warning: '注意',
  critical: '重要',
};

/** Bucket a notice level; legacy spellings and unknown values fall back to `info`. */
export function noticeLevel(level: string | undefined): NoticeLevel {
  switch ((level ?? '').toLowerCase()) {
    case 'warning':
    case 'warn':
      return 'warning';
    case 'critical':
    case 'bad':
    case 'error':
      return 'critical';
    default:
      return 'info';
  }
}

/** Session dismissal key: the id when the feed carries one, the body otherwise. */
export function noticeKey(notice: { id?: number | string; body: string }): string {
  return notice.id !== undefined ? `id:${notice.id}` : `body:${notice.body}`;
}

/** Route parameter for `/notices/:noticeId`; numeric ids stay readable. */
export function noticeDetailId(notice: { id?: number | string; body: string }): string {
  return notice.id !== undefined ? String(notice.id) : `body-${notice.body}`;
}

export function noticePath(notice: { id?: number | string; body: string }): string {
  return `/notices/${encodeURIComponent(noticeDetailId(notice))}`;
}

function readStoredKeys(kind: 'read' | 'dismissed'): string[] {
  const memory = kind === 'read' ? memoryRead : memoryDismissed;
  try {
    const key = kind === 'read' ? READ_NOTICES_STORAGE_KEY : DISMISSED_NOTICES_STORAGE_KEY;
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
    const stored = Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : [];
    // Reads succeed even when `setItem` throws (quota exceeded / private mode),
    // so always merge the in-memory fallback set to keep dismissals effective.
    return [...new Set([...stored, ...memory])];
  } catch {
    return [...memory];
  }
}

function readLegacyDismissed(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(LEGACY_DISMISSED_STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

/** Read/dismissed ids live in localStorage, so a refresh or a new tab keeps
 *  the same unread count. Closing a notice also counts as handling it. */
export function readNoticeState(): NoticeReadState {
  return {
    read: readStoredKeys('read'),
    dismissed: [...new Set([...readStoredKeys('dismissed'), ...readLegacyDismissed()])],
  };
}

function persistKey(kind: 'read' | 'dismissed', key: string) {
  const memory = kind === 'read' ? memoryRead : memoryDismissed;
  const storageKey = kind === 'read' ? READ_NOTICES_STORAGE_KEY : DISMISSED_NOTICES_STORAGE_KEY;
  const next = [...new Set([...readStoredKeys(kind), key])];
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
    memory.delete(key);
  } catch {
    /* Storage disabled: the in-memory set still carries this visit. */
    memory.add(key);
  }
}

function notifyNoticeStateChanged() {
  window.dispatchEvent(new Event(NOTICE_STATE_EVENT));
}

/** Shared persisted read state. Same-tab updates use a custom event; other
 *  tabs arrive through the browser `storage` event. */
export function useNoticeState(): NoticeReadState & {
  markRead: (notice: { id?: number | string; body: string }) => void;
  dismiss: (notice: { id?: number | string; body: string }) => void;
} {
  const [state, setState] = useState<NoticeReadState>(readNoticeState);

  useEffect(() => {
    const sync = () => setState(readNoticeState());
    window.addEventListener('storage', sync);
    window.addEventListener(NOTICE_STATE_EVENT, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(NOTICE_STATE_EVENT, sync);
    };
  }, []);

  const markRead = useCallback((notice: { id?: number | string; body: string }) => {
    persistKey('read', noticeKey(notice));
    notifyNoticeStateChanged();
    setState(readNoticeState());
  }, []);

  const dismiss = useCallback((notice: { id?: number | string; body: string }) => {
    const key = noticeKey(notice);
    persistKey('read', key);
    persistKey('dismissed', key);
    notifyNoticeStateChanged();
    setState(readNoticeState());
  }, []);

  return useMemo(() => ({ ...state, markRead, dismiss }), [state, markRead, dismiss]);
}

const seenNoticeKeysCache = new WeakMap<NoticeReadState, ReadonlySet<string>>();

function seenNoticeKeys(state: NoticeReadState): ReadonlySet<string> {
  const cached = seenNoticeKeysCache.get(state);
  if (cached) return cached;
  const built = new Set<string>([...state.read, ...state.dismissed]);
  seenNoticeKeysCache.set(state, built);
  return built;
}

export function noticeIsRead(
  notice: { id?: number | string; body: string },
  state: NoticeReadState,
): boolean {
  return seenNoticeKeys(state).has(noticeKey(notice));
}

/** Top-of-page queue: only unread notices that were not closed, highest
 *  severity first and then in feed order. The UI renders at most three. */
export function activeNoticeQueue<T extends { body: string; level?: string }>(
  notices: readonly T[],
  state: NoticeReadState,
): T[] {
  return notices
    .map((notice, index) => ({ notice, index, level: noticeLevel(notice.level) }))
    .filter(({ notice }) => notice.body.trim() && !noticeIsRead(notice, state))
    .sort((a, b) => NOTICE_LEVEL_WEIGHT[b.level] - NOTICE_LEVEL_WEIGHT[a.level] || a.index - b.index)
    .map(({ notice }) => notice);
}

/** Newest first by `created_at`; the feed order (id desc) breaks ties, and
 *  notices without a timestamp keep their relative order at the end. */
export function sortNoticesByTime<T extends { id?: number | string; created_at?: number }>(notices: readonly T[]): T[] {
  return [...notices].sort((a, b) => {
    const byTime = (b.created_at ?? 0) - (a.created_at ?? 0);
    if (byTime !== 0) return byTime;
    const left = Number(a.id ?? 0);
    const right = Number(b.id ?? 0);
    return Number.isFinite(left) && Number.isFinite(right) ? right - left : 0;
  });
}

/** Feed state for the bar and the detail page (same query key → one request). */
export function useSiteNoticesFeed() {
  const { client, connected, authEpoch, bootstrapReady, rolesReady, isAdmin, isPlanner } = useSessionAccess();
  const ready = bootstrapReady && (!connected || rolesReady);
  const roleSig = `${isAdmin ? 1 : 0}:${isPlanner ? 1 : 0}`;
  const query = useQuery<SiteNoticesResponse>({
    key: ready ? `site-notices:${connected ? 'auth' : 'anon'}:${authEpoch}:${roleSig}` : null,
    interval: POLL_INTERVAL_MS * 4,
    fetcher: (signal) => reads.siteNotices(client, signal),
  });
  const notices = query.data?.notices;
  const list = useMemo(
    () => (Array.isArray(notices) ? notices.filter((notice) => typeof notice?.body === 'string' && notice.body.trim()) : []),
    [notices],
  );
  return { notices: list, loading: query.loading, error: query.error, refresh: query.refresh };
}

export function useSiteNotices(): SiteNotice[] {
  return useSiteNoticesFeed().notices;
}
