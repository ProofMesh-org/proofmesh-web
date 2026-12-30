import { Link } from 'react-router-dom';
import { ApiError, errorMessage, type ApiClient } from '@/api/client';
import type { AccountPointsDetails, GithubAccount, Leaderboard, WorkNodeRef } from '@/api/types';
import { Badge } from '@/components/ui';
import { formatInteger, formatPercent } from '@/core/format';
import { useQuery, type QueryState } from '@/core/hooks';
import { formatScore, formatTimestamp, isFiniteNumber } from './format';
import {
  contributionBreakdown, findRankedMember, leaseProgress, pointsTimeline, readAccountLeaderboard,
  readAccountPoints, type Contribution,
} from './points';
import './AccountPointsPanel.css';

interface Props {
  memberId?: string | null;
  client: ApiClient;
  capabilities?: string[];
  credits?: GithubAccount['credits'];
  solved?: WorkNodeRef[];
}

const pollIntervalMs = 90_000;

export function AccountPointsPanel({ memberId, client, capabilities, credits, solved = [] }: Props) {
  const board = useQuery({
    key: memberId ?? null,
    fetcher: (signal) => readAccountLeaderboard(client, signal),
    interval: pollIntervalMs,
    clearDataOnUnauthorized: true,
  });
  const details = useQuery({
    key: capabilities?.includes('member_points') && memberId ? memberId : null,
    fetcher: (signal) => readAccountPoints(client, memberId!, signal),
    interval: pollIntervalMs,
    clearDataOnUnauthorized: true,
  });
  const denied = [board.error, details.error].some((error) => error instanceof ApiError && error.unauthorized);
  return (
    <section className="card account-points" aria-label="个人积分">
      <header className="account-points-header">
        <h2>个人积分</h2>
        {memberId && <Link to="/monitor?tab=leaderboard">查看全站排行榜</Link>}
      </header>
      {!memberId ? <p>绑定具名成员身份后即可查看个人积分。</p>
        : denied ? <p role="status">当前会话无法读取个人积分。请检查成员凭据。</p>
        : <PointsContent
            board={board}
            details={details}
            memberId={memberId}
            credits={credits}
            solved={solved}
          />}
    </section>
  );
}

function PointsContent({
  board, details, memberId, credits, solved,
}: Required<Pick<Props, 'memberId' | 'solved'>> & {
  board: QueryState<Leaderboard>;
  details: QueryState<AccountPointsDetails>;
  credits: Props['credits'];
}) {
  const boardData = board.error ? null : board.data;
  const detailData = details.error ? null : details.data;
  const ranked = findRankedMember(boardData, memberId);
  const member = ranked?.member;
  const internal = credits?.internal;
  const mainSite = credits?.main_site;
  const legacyFallback = board.error instanceof ApiError && board.error.status === 404;
  const score = boardData ? (member ? member.total_score : 0) : legacyFallback ? internal?.score : undefined;
  const share = boardData ? member?.share_pct : legacyFallback ? internal?.share_pct : undefined;
  const rank = boardData ? ranked?.rank : legacyFallback ? internal?.rank : undefined;
  const breakdown = contributionBreakdown(member, detailData);
  const trend = pointsTimeline(detailData, solved);
  const quota = leaseProgress(member, boardData?.scoring_source, detailData);
  const rateLimit = [board.error, details.error].find((error) => error instanceof ApiError && error.rateLimited);
  const zero = score === 0;
  return (
    <>
      {rateLimit instanceof ApiError && <p role="status">{pointsRateLimitMessage(rateLimit)}</p>}
      {board.error && !legacyFallback && !rateLimit && <p role="status">暂时无法读取积分榜，请稍后再试。</p>}
      {!board.data && !board.error && <p role="status">正在读取积分榜…</p>}
      <dl className="account-points-totals" aria-label="积分来源">
        <div>
          <dt>内部贡献分</dt>
          <dd className="account-points-score">
            {isFiniteNumber(score) ? (boardData ? formatInteger(score) : formatScore(score)) : '—'}
          </dd>
        </div>
        <div>
          <dt>全站排名</dt>
          <dd>{isFiniteNumber(rank) ? `排名 #${formatInteger(rank)}` : '—'}</dd>
        </div>
        <div>
          <dt>全站贡献占比</dt>
          <dd>{isFiniteNumber(share) ? `占比 ${formatPercent(share)}` : '—'}</dd>
        </div>
        {mainSite && isFiniteNumber(mainSite.points) && (
          <div>
            <dt>主站积分</dt>
            <dd className="account-points-score">{formatInteger(mainSite.points)}</dd>
            {mainSite.source && <dd className="hint">来源：{mainSite.source}</dd>}
            {isFiniteNumber(mainSite.synced_at) && mainSite.synced_at > 0 && (
              <dd className="hint">同步于 {formatTimestamp(mainSite.synced_at)}</dd>
            )}
          </div>
        )}
      </dl>
      {zero && <p>暂无积分。<Link to="/workbench">前往工作台</Link>认领节点，开始贡献。</p>}
      {(boardData || detailData) && (
        <div className="account-points-grid">
          <section aria-label="贡献来源">
            <h3>贡献来源</h3>
            <ContributionChart parts={breakdown.parts} unit={breakdown.unit} />
            {breakdown.counts && <ContributionChart parts={breakdown.counts} unit="次" />}
            {member && (
              <p className="hint">
                活跃 {formatInteger(member.active_minutes)} 分钟 · 自报 Token {formatInteger(member.self_reported_tokens)}
              </p>
            )}
          </section>
          <section aria-label="近期趋势">
            <h3>近期趋势</h3>
            {trend.days.length ? <TrendChart days={trend.days} unit={trend.unit} />
              : <p className="hint">当前 Host 未提供带时间的明细。现有贡献可在分项图中比较。</p>}
          </section>
        </div>
      )}
      <section aria-label="最近贡献">
        <h3>最近贡献</h3>
        {trend.recent.length > 0 ? (
          <ul className="account-points-events">
            {trend.recent.map((entry, index) => (
              <li key={`${entry.task_id}:${entry.node_id}:${index}`}>
                <Link to={`/workbench/${encodeURIComponent(entry.task_id)}?tab=tree&node=${encodeURIComponent(entry.node_id)}`}>
                  {entry.task_id} / {entry.node_id}
                </Link>
                <Badge tone="skin">{entry.label}</Badge>
                {entry.score !== undefined && <span>{formatScore(entry.score)} 分</span>}
                {isFiniteNumber(entry.at) && entry.at > 0 && <span className="hint">{formatTimestamp(entry.at)}</span>}
              </li>
            ))}
          </ul>
        ) : <p className="hint">暂无最近贡献明细。</p>}
      </section>
      {quota && (
        <section aria-label="并发租约积分权益">
          <h3>并发租约</h3>
          <p>积分已解锁 {quota.extra_leases} 个额外名额。</p>
          {quota.points_until_next === null ? <p className="hint">已达到积分可解锁的名额上限。</p> : (
            <>
              <progress
                aria-label="解锁下一档租约名额的进度"
                max={quota.points_since_last + quota.points_until_next}
                value={quota.points_since_last}
              />
              <p className="hint">再获得 {formatScore(quota.points_until_next)} 分可解锁 1 个名额。</p>
            </>
          )}
        </section>
      )}
    </>
  );
}

function pointsRateLimitMessage(error: ApiError) {
  return errorMessage(new ApiError('HTTP 429', {
    path: error.path,
    status: error.status,
    retryAfterAt: error.retryAfterAt,
    retryAfterSeconds: error.retryAfterSeconds,
  }));
}

function ContributionChart({ parts, unit }: { parts: Contribution[]; unit: string }) {
  const positiveTotal = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  return (
    <>
      <div className="account-points-bar" aria-hidden="true">
        {positiveTotal > 0 && parts.filter((part) => part.value > 0).map((part) => (
          <span key={part.source} data-source={part.source} style={{ flexBasis: `${100 * (part.value / positiveTotal)}%` }} />
        ))}
      </div>
      <ul className="account-points-legend" aria-label={`贡献构成（${unit}）`}>
        {parts.map((part) => (
          <li key={part.source} tabIndex={0}>
            <span className="account-points-dot" data-source={part.source} aria-hidden="true" />
            {part.label} <strong>{formatScore(part.value)} {unit}</strong>
          </li>
        ))}
      </ul>
    </>
  );
}

function TrendChart({ days, unit }: { days: { day: string; score: number }[]; unit: string }) {
  const top = Math.max(0, ...days.map(({ score }) => score));
  const bottom = Math.min(0, ...days.map(({ score }) => score));
  const relative = (value: number) => (value - bottom) / (top - bottom || 1);
  return (
    <>
      <div className="account-points-trend" aria-hidden="true">
        {days.map(({ day, score }) => (
          <div key={day} className="account-points-trend-column" title={`${day} · ${formatScore(score)}`}>
            <span style={{ bottom: `${100 * relative(Math.min(score, 0))}%`, height: `${100 * Math.abs(relative(score) - relative(0))}%` }} />
          </div>
        ))}
      </div>
      <div className="account-points-trend-range hint" aria-hidden="true">
        <span>{days[0]?.day}</span>
        {days.length > 1 && <span>{days.at(-1)?.day}</span>}
      </div>
      <details className="account-points-trend-values">
        <summary>{unit}明细（UTC）</summary>
        <ul>{days.map(({ day, score }) => <li key={day}><time dateTime={day}>{day}</time> · {formatScore(score)}</li>)}</ul>
      </details>
    </>
  );
}
