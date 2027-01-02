/* Site notice detail (`/notices/:noticeId`).
 *
 * The notice feed is small and identity-scoped, so this page picks one entry
 * out of `useSiteNoticesFeed()` — the same query the notice bar already holds
 * — instead of adding a single-notice endpoint. A notice that was revoked or
 * expired simply drops out of the feed, and the page falls back to the
 * "not found" state.
 */

import { useEffect } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { formatDateTime } from '@/core/format';
import {
  NOTICE_LEVEL_LABEL,
  noticeDetailId,
  noticeLevel,
  noticePath,
  stableNoticeId,
  useNoticeState,
  useSiteNoticesFeed,
  type NoticeLevel,
} from '@/core/notices';

export function NoticePage() {
  const { noticeId = '' } = useParams<{ noticeId: string }>();
  const { notices, loading, error, refresh, hasCursor } = useSiteNoticesFeed();
  const noticeState = useNoticeState();
  const notice = notices.find((item) => noticeDetailId(item) === noticeId);
  const level: NoticeLevel = notice ? noticeLevel(notice.level) : 'info';

  useEffect(() => {
    document.title = '站点公告 · ProofMesh';
  }, []);

  useEffect(() => {
    if (notice && !error) noticeState.markRead(notice);
  }, [notice, error, noticeState.markRead]);

  // In-app visits to old bookmarks can match only the already visible feed.
  if (noticeId.startsWith('body-')) {
    const matches = notices.filter(item => !stableNoticeId(item) && item.body === noticeId.slice(5));
    return <Navigate replace to={matches.length === 1 ? noticePath(matches[0]) : '/notices'} />;
  }

  if (!notice) {
    return (
      <div className="notice-page">
        <nav className="breadcrumb" aria-label="面包屑">
          <Link to="/notices">站点公告</Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page">公告详情</span>
        </nav>
        <div className="page-head">
          <h1>站点公告</h1>
        </div>
        <section className="card" role={error ? 'alert' : 'status'}>
          {loading && notices.length === 0 ? (
            <p className="hint">正在读取公告…</p>
          ) : error ? (
            <>
              <p>暂时无法读取公告：{errorMessage(error)}</p>
              <div className="actions">
                <button type="button" className="button button-small" onClick={refresh}>
                  重试
                </button>
                <Link className="button button-small button-quiet" to="/notices">返回公告列表</Link>
              </div>
            </>
          ) : (
            <>
              <p>{noticeId.startsWith('~')
                ? '临时链接已失效，请从公告列表重新打开。'
                : hasCursor ? '当前载入的公告中未找到这条公告。' : '这条公告不存在，可能已被撤回或已过期。'}</p>
              <div className="actions">
                <Link className="button button-small" to="/notices">返回公告列表</Link>
                <Link className="button button-small button-quiet" to="/">返回首页</Link>
              </div>
            </>
          )}
        </section>
      </div>
    );
  }

  const publishedAt = notice.created_at ? formatDateTime(notice.created_at) : '';
  const windowMeta = [
    notice.starts_at ? `生效 ${formatDateTime(notice.starts_at)}` : '',
    notice.expires_at ? `截止 ${formatDateTime(notice.expires_at)}` : '',
  ].filter(Boolean);

  return (
    <div className="notice-page">
      <nav className="breadcrumb" aria-label="面包屑">
        <Link to="/notices">站点公告</Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">公告详情</span>
      </nav>
      <div className="page-head">
        <h1>站点公告</h1>
      </div>
      <article className="card notice-detail" data-level={level}>
        <div className="notice-detail-head">
          <span className="notice-bar-level">{NOTICE_LEVEL_LABEL[level]}</span>
          {publishedAt ? <span className="card-meta">发布于 {publishedAt}</span> : null}
        </div>
        <p className="notice-detail-body" id="notice-detail-body">
          {notice.body}
        </p>
        {!stableNoticeId(notice) ? <p className="hint">这是临时链接，无法分享。刷新后请从公告列表重新打开。</p> : null}
        {windowMeta.length > 0 ? <p className="notice-detail-meta">{windowMeta.join(' · ')}</p> : null}
        <div className="actions">
          <Link className="button button-small" to="/notices">返回公告列表</Link>
          <Link className="button button-small button-quiet" to="/">返回首页</Link>
        </div>
      </article>
    </div>
  );
}
