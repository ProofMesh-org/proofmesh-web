import { memo, useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  NOTICE_LEVEL_LABEL,
  activeNoticeQueue,
  noticeKey,
  noticeLevel,
  noticePath,
  useNoticeState,
} from '@/core/notices';
import { CloseIcon } from './Modal';

export interface SiteNotice {
  id?: string | number;
  body: string;
  level?: string;
}

/** Up to three unread notices as a compact layered stack. Only the front card
 *  is interactive; reading or closing it surfaces the next unread notice. The
 *  remaining queue is counted by the header bell instead of rendered inline. */
export const SiteNoticeBar = memo(function SiteNoticeBar({ notices }: { notices: SiteNotice[] }) {
  const location = useLocation();
  const noticeState = useNoticeState();
  const hiddenRoute = location.pathname === '/notices' || location.pathname.startsWith('/notices/');
  const queue = useMemo(
    () => (hiddenRoute ? [] : activeNoticeQueue(notices, noticeState)),
    [hiddenRoute, notices, noticeState],
  );

  if (hiddenRoute) return null;
  if (queue.length === 0) return null;

  const layers = queue.slice(0, 3);
  return (
    <div className="notice-bars" role="region" aria-label="站点公告">
      <div className="notice-stack" data-count={layers.length}>
        {layers.map((notice, depth) => {
          const key = noticeKey(notice);
          const level = noticeLevel(notice.level);
          const label = NOTICE_LEVEL_LABEL[level];
          const excerpt = notice.body.replace(/\s+/g, ' ').trim().slice(0, 40);
          const front = depth === 0;
          return (
            <div
              key={key}
              className="notice-layer"
              data-depth={depth}
              aria-hidden={front ? undefined : true}
            >
              <div className="notice-bar" data-level={level}>
                <span className="notice-bar-level">{label}</span>
                <p className="notice-bar-body">{notice.body}</p>
                {front ? (
                  <>
                    <Link
                      className="notice-bar-more"
                      to={noticePath(notice)}
                      aria-label={`查看公告详情：${excerpt}`}
                      onClick={() => noticeState.markRead(notice)}
                    >
                      查看
                    </Link>
                    <button
                      type="button"
                      className="notice-bar-close"
                      aria-label={`关闭公告：${excerpt}`}
                      title="关闭这条公告（以后不再显示）"
                      onClick={() => noticeState.dismiss(notice)}
                    >
                      <CloseIcon />
                    </button>
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
