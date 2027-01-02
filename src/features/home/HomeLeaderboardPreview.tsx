/* Compact Top 10 contributor leaderboard preview on HomePage (#346).
 *
 * Privacy & render-isolation rules:
 * - Subscribes only to `useSessionAccess()` so the 15s `/api/health` heartbeat
 *   never forces re-renders on the landing page.
 * - Never fetches `/api/leaderboard` or discloses named member rankings unless
 *   `bootstrapReady && canOpenWorkbench` holds.
 * - Keeps the `/leaderboard` entry available in every state (loaded, empty,
 *   failed, or unauthorized).
 */

import { memo, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { paths, reads } from '@/api/endpoints';
import type { Leaderboard } from '@/api/types';
import { ArrowIcon } from '@/components/icons';
import { formatBoardScore, formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { githubBindingState, useSessionAccess } from '@/core/session';
import '@/styles/home-leaderboard.css';

const PREVIEW_LIMIT = 10;

function boardScopeLabel(board: Leaderboard | null): string {
  if (!board) return '当前赛季 · 前 10 名';
  if (board.historical_available === true || board.scoring_source === 'proofmesh-points') {
    return 'S1 动态积分榜 · 前 10 名';
  }
  return '贡献榜 · 前 10 名';
}

export const HomeLeaderboardPreview = memo(function HomeLeaderboardPreview() {
  const { client, authEpoch, bootstrap, bootstrapReady, canOpenWorkbench } = useSessionAccess();
  const canReadBoard = bootstrapReady && canOpenWorkbench;
  const githubUnbound = githubBindingState(bootstrap) === 'unbound';

  const query = useQuery<Leaderboard>({
    key: canReadBoard ? `home-leaderboard:${authEpoch}` : null,
    fetcher: (signal) => reads.leaderboard(client, signal, PREVIEW_LIMIT),
    clearDataOnUnauthorized: true,
  });

  const unauthorized =
    (bootstrapReady && !canReadBoard) ||
    (query.error instanceof ApiError && query.error.unauthorized);
  const loading = !bootstrapReady || (canReadBoard && !query.data && !query.error);

  const members = query.data?.members ?? [];
  const totalMembers =
    typeof query.data?.members_total === 'number'
      ? Math.max(query.data.members_total, members.length)
      : members.length;
  const topMembers = useMemo(
    () => members.slice(0, PREVIEW_LIMIT).map((item, index) => ({ ...item, rank: index + 1 })),
    [members],
  );
  const scopeText = unauthorized ? '当前赛季 · 前 10 名' : boardScopeLabel(query.data);

  return (
    <section className="card home-leaderboard-card" aria-labelledby="home-leaderboard-title">
      <div className="card-head home-leaderboard-head">
        <div className="home-leaderboard-title-group">
          <h2 id="home-leaderboard-title">贡献排行榜</h2>
          <span className="card-meta">{scopeText}</span>
        </div>
        <Link className="text-link home-leaderboard-more" to="/leaderboard">
          查看完整榜单
          <ArrowIcon />
        </Link>
      </div>

      {unauthorized ? (
        <div className="home-leaderboard-gate" role="status">
          <p className="hint">
            {githubUnbound
              ? `GitHub 已登录为 ${bootstrap.github_username}，绑定成员身份后可查看贡献排名。`
              : '登录后查看当前赛季贡献榜前 10 名。'}
          </p>
          <div className="actions">
            {githubUnbound ? (
              <Link className="button button-primary button-small" to="/account">
                完成加入团队
              </Link>
            ) : bootstrap.github_enabled ? (
              <a className="button button-primary button-small" href={paths.githubStart()}>
                使用 GitHub 登录
              </a>
            ) : (
              <Link className="button button-primary button-small" to="/account">
                令牌登录
              </Link>
            )}
            <Link className="button button-small button-quiet" to="/leaderboard">
              进入排行榜
            </Link>
          </div>
        </div>
      ) : loading ? (
        <div className="home-leaderboard-skeleton" role="status" aria-busy="true">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="home-leaderboard-skeleton-row">
              <span className="skeleton-line" />
            </div>
          ))}
          <span className="sr-only">正在读取贡献排行榜…</span>
        </div>
      ) : query.error && !query.data ? (
        <div className="home-leaderboard-empty" role="alert">
          <p className="hint">暂时无法读取排行榜：{errorMessage(query.error)}</p>
          <div className="actions">
            <button
              type="button"
              className="button button-small"
              disabled={query.loading}
              onClick={query.refresh}
            >
              重试
            </button>
            <Link className="button button-small button-quiet" to="/leaderboard">
              前往完整榜单
            </Link>
          </div>
        </div>
      ) : topMembers.length === 0 ? (
        <div className="home-leaderboard-empty" role="status">
          <p className="hint">当前榜单暂无入账记录。</p>
        </div>
      ) : (
        <>
          <div className="home-leaderboard-table-wrap">
            <table className="home-leaderboard-table" aria-label="贡献榜前 10 名">
              <thead>
                <tr>
                  <th scope="col" className="col-rank">#</th>
                  <th scope="col" className="col-member">成员</th>
                  <th scope="col" className="col-leaves">已验证叶子</th>
                  <th scope="col" className="col-score">得分</th>
                </tr>
              </thead>
              <tbody>
                {topMembers.map((row) => (
                  <tr key={row.member} data-top={row.rank <= 3 ? 'true' : undefined}>
                    <td className="col-rank">{formatInteger(row.rank)}</td>
                    <td className="col-member">{row.member}</td>
                    <td className="col-leaves">{formatInteger(row.verified_leaves)}</td>
                    <td className="col-score">{formatBoardScore(row.total_score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalMembers > PREVIEW_LIMIT ? (
            <div className="home-leaderboard-foot">
              <span className="card-meta">共 {formatInteger(totalMembers)} 位贡献者</span>
              <Link className="text-link" to="/leaderboard">
                查看全部排名
                <ArrowIcon />
              </Link>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
});
