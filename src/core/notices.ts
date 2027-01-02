/* Site notices have one owner in the app shell. Queries mounted independently
 * (e.g. an embedded admin panel) still work without a shell provider. */
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';
import { apiBase, POLL_INTERVAL_MS } from '@/api/config';
import { paths } from '@/api/endpoints';
import type { SiteNotice, SiteNoticesResponse } from '@/api/types';
import { basePath } from './base';
import { useQuery, type QueryResult } from './hooks';
import { attachLocalNoticeIds, noticeKey } from './noticeIds';
import { NoticeReaderContext, useNoticeReader, type NoticeReadState } from './noticeState';
import { useSession } from './session';

export { noticeDetailId, noticeKey, noticePath, sanitizeLegacyNoticeLocation, stableNoticeId } from './noticeIds';
export {
  READ_NOTICES_STORAGE_KEY, DISMISSED_NOTICES_STORAGE_KEY, readNoticeState, useNoticeState, type NoticeReadState,
} from './noticeState';

export type NoticeLevel = 'info' | 'warning' | 'critical';
const NOTICE_LEVEL_WEIGHT: Record<NoticeLevel, number> = { critical: 3, warning: 2, info: 1 };

/** Short level label shared by the bar pill and the detail page. */
export const NOTICE_LEVEL_LABEL: Record<NoticeLevel, string> = {
  info: '公告',
  warning: '注意',
  critical: '重要',
};

/** Bucket a notice level; legacy spellings and unknown values fall back to `info`. */
export function noticeLevel(level: string | undefined): NoticeLevel {
  switch (typeof level === 'string' ? level.toLowerCase() : '') {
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

type NoticesQuery = QueryResult<SiteNoticesResponse> & { scope: string | null };
const FeedContext = createContext<NoticesQuery | null>(null);

function useNoticeScope() {
  const session = useSession();
  const { bootstrapReady, bootstrap, authEpoch, connected, rolesReady, roles, memberId, hostCredential } = session;
  const named = typeof memberId === 'string' && Boolean(memberId.trim());
  const ready = bootstrapReady && (!connected || (rolesReady && (named || hostCredential)));
  const reader = ready ? JSON.stringify([
    apiBase(), basePath(), connected, memberId, [...new Set(roles)].sort(), session.isAdmin,
    hostCredential ? authEpoch : null,
  ]) : null;
  const scope = reader && JSON.stringify(['site-notices', reader, authEpoch, bootstrap.github_bound, Boolean(session.token)]);
  return { session, reader, scope };
}

function useOwnedNotices({ session, scope }: ReturnType<typeof useNoticeScope>, enabled: boolean): NoticesQuery {
  const { client, healthError, refreshHealth } = session;
  const query: QueryResult<SiteNoticesResponse> = useQuery<SiteNoticesResponse>({
    key: enabled ? scope : null,
    interval: POLL_INTERVAL_MS * 4,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      // React StrictMode may tear down a just-mounted subscription immediately.
      await Promise.resolve();
      signal.throwIfAborted();
      // A path-only ETag cannot distinguish two roles of the same member.
      const data = await client.get<SiteNoticesResponse>(paths.siteNotices(), { signal, noCache: true });
      if (Array.isArray(data?.notices) && !signal.aborted) {
        // Respect an explicit private flag even if a proxy handed a guest an
        // incorrect response. Older Hosts may omit this field on public rows.
        const notices = session.connected ? data.notices : data.notices.filter(item => item?.public !== false);
        await attachLocalNoticeIds(notices, query.data?.notices, signal);
        return { ...data, notices };
      }
      return data;
    },
  });
  if (!enabled) return { ...query, scope: null };
  if (!scope) {
    const error = healthError ?? (session.bootstrapReady && session.rolesReady
      ? new Error('未能确认当前身份，请重新核实身份。') : null);
    return { ...query, scope, loading: !error, error, refresh: refreshHealth };
  }
  return { ...query, scope, loading: query.loading || (!query.error && !query.updatedAt && !query.data) };
}

/** The layout owns a single timer and in-flight read until the last shell
 * subscriber leaves. Switching between child routes cannot abort the feed. */
export function SiteNoticesProvider({ children }: { children: ReactNode }) {
  const identity = useNoticeScope();
  const query = useOwnedNotices(identity, true);
  const reader = useNoticeReader(identity.reader, !identity.session.connected, Boolean(identity.session.memberId));
  return createElement(NoticeReaderContext.Provider, { value: reader },
    createElement(FeedContext.Provider, { value: query }, children));
}

export function useSiteNoticesQuery(enabled = true): NoticesQuery {
  const shared = useContext(FeedContext);
  const identity = useNoticeScope();
  const own = useOwnedNotices(identity, enabled && !shared);
  return enabled && shared && shared.scope === identity.scope ? shared : own;
}

export function useSiteNoticesFeed() {
  const query = useSiteNoticesQuery();
  const reader = useContext(NoticeReaderContext);
  const notices = reader === null ? undefined : query.data?.notices;
  const list = useMemo(
    () => (Array.isArray(notices) ? notices.filter((notice) => typeof notice?.body === 'string' && notice.body.trim()) : []),
    [notices],
  );
  return {
    notices: list, loading: query.loading || (!query.error && reader === null),
    error: query.error, refresh: query.refresh, hasCursor: Boolean(query.data?.next_cursor),
  };
}

export function useSiteNotices(): SiteNotice[] {
  return useSiteNoticesFeed().notices;
}
