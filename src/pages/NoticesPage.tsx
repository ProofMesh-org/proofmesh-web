/* Site notices index (`/notices`).
 *
 * The list reuses the notice feed the bar and the detail page already hold
 * (`GET /api/site-notices`), ordered newest-first by `created_at`. Each row
 * links to `/notices/:noticeId`; a notice withdrawn by the Host simply drops
 * out of the feed.
 */

import { useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { formatDateTime } from '@/core/format';
import {
  NOTICE_LEVEL_LABEL,
  noticeDetailId,
  noticeIsRead,
  noticeLevel,
  noticePath,
  sortNoticesByTime,
  stableNoticeId,
  useNoticeState,
  useSiteNoticesFeed,
} from '@/core/notices';

export function NoticesPage() {
  const { notices, loading, error, refresh, hasCursor } = useSiteNoticesFeed();
  const noticeState = useNoticeState();
  const ordered = useMemo(() => sortNoticesByTime(notices), [notices]);
  const unreadCount = useMemo(
    () => ordered.filter((notice) => !noticeIsRead(notice, noticeState)).length,
    [ordered, noticeState],
  );

  useEffect(() => {
    document.title = '站点公告 · ProofMesh';
  }, []);

  return (
    <div className="notices-page">
      <div className="page-head">
        <h1>站点公告</h1>
        {notices.length > 0 ? (
          <span className="card-meta">未读 {unreadCount} · {hasCursor ? '当前已载入' : '共'} {notices.length} 条 · 按发布时间倒序</span>
        ) : null}
      </div>

      {error && notices.length === 0 ? (
        <section className="card" role="alert">
          <p>暂时无法读取公告：{errorMessage(error)}</p>
          <div className="actions">
            <button type="button" className="button button-small" onClick={refresh}>
              重试
            </button>
          </div>
        </section>
      ) : loading && notices.length === 0 ? (
        <section className="card skeleton-card" aria-busy="true" />
      ) : notices.length === 0 ? (
        <section className="card" role="status">
          <p>暂无公告。</p>
        </section>
      ) : (
        <ol className="notice-list" aria-label="公告列表">
          {ordered.map((notice) => {
            const level = noticeLevel(notice.level);
            const read = noticeIsRead(notice, noticeState);
            return (
              <li key={noticeDetailId(notice)}>
                <Link
                  className="card notice-list-row"
                  to={noticePath(notice)}
                  data-level={level}
                  data-read={read ? 'true' : 'false'}
                >
                  <span className="notice-bar-level">{NOTICE_LEVEL_LABEL[level]}</span>
                  <span className="notice-list-body">{notice.body}</span>
                  <span className="notice-list-meta">
                    {!stableNoticeId(notice) ? <span className="card-meta">仅当前标签页可打开</span> : null}
                    <span className="notice-read-state" data-read={read ? 'true' : 'false'}>
                      {read ? '已读' : '未读'}
                    </span>
                    {notice.created_at ? (
                      <time className="card-meta notice-list-time" dateTime={new Date(notice.created_at * 1000).toISOString()}>
                        {formatDateTime(notice.created_at)}
                      </time>
                    ) : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
