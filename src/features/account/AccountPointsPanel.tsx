import { Link } from 'react-router-dom';
import { useMemo } from 'react';
import { ApiError, errorMessage, type ApiClient } from '@/api/client';
import type { GithubAccount, Leaderboard, WorkNodeRef } from '@/api/types';
import { Badge } from '@/components/ui';
import { formatInteger, formatPercent } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { formatScore, formatTimestamp, isFiniteNumber } from './format';
import {
  contributionBreakdown, createPointsReader, findRankedMember, leaseProgress, pointsAccessDenied, pointsTimeline,
  type Contribution, type PointsSnapshot,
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
  const hasDetail = capabilities?.includes('member_points') ?? false;
  const needsHistoricalMember = !isFiniteNumber(credits?.internal?.score);
  const fetcher = useMemo(
    () => createPointsReader(client, memberId ?? '', hasDetail, needsHistoricalMember),
    [client, memberId, hasDetail, needsHistoricalMember],
  );
  const query = useQuery({
    key: memberId ? JSON.stringify([memberId, hasDetail, needsHistoricalMember]) : null,
    fetcher,
    interval: pollIntervalMs,
    clearDataOnUnauthorized: true,
  });
  const denied = memberId && pointsAccessDenied(client, memberId);
  const rateLimit = query.error instanceof ApiError && query.error.rateLimited ? query.error : null;
  return (
    <section className="card account-points" aria-label="个人积分">
      <header className="account-points-header">
        <h2>个人积分</h2>
        {memberId && <Link to="/monitor?tab=leaderboard">查看全站排行榜</Link>}
      </header>
      {rateLimit && <p role="status">{pointsRateLimitMessage(rateLimit)}</p>}
      {!memberId ? <p>绑定具名成员身份后即可查看个人积分。</p>
        : denied ? <p role="status">当前会话无法读取个人积分。请检查成员凭据。</p>
        : <PointsContent
            data={query.data}
            error={query.error}
            memberId={memberId}
            credits={credits}
            solved={solved}
          />}
    </section>
  );
}

function PointsContent({
  data, error, memberId, credits, solved,
}: Required<Pick<Props, 'memberId' | 'solved'>> & {
  data: PointsSnapshot | null;
  error: Error | null;
  credits: Props['credits'];
}) {
  const boardData = data?.board.data ?? null;
  const boardError = data?.board.error;
  const detailData = data?.details ?? null;
  const ranked = findRankedMember(boardData, memberId);
  const member = ranked?.member;
  const internal = credits?.internal;
  const mainSite = credits?.main_site;
  // Older Hosts inline the historical board. Never fetch the full history or
  // let that legacy field override a modern Host's explicit capability flag.
  const legacyHistory = boardData && boardData.historical_available === undefined
    ? (boardData as Leaderboard & { historical_leaderboard?: Leaderboard }).historical_leaderboard
    : undefined;
  const historicalRanked = findRankedMember(legacyHistory, memberId);
  const displayMember = member ?? historicalRanked?.member;
  const isPointsSeason = boardData?.historical_available === true || Boolean(legacyHistory);
  const historicalSummary = !isPointsSeason ? null
    : internal && isFiniteNumber(internal.score)
      ? { total_score: internal.score, rank: internal.rank, verified_leaves: undefined }
      : historicalRanked
        ? { ...historicalRanked.member, rank: historicalRanked.rank }
        : data?.historicalMember ?? null;
  const hasHistoricalRecord = historicalSummary !== null && isFiniteNumber(historicalSummary.total_score);
  const legacyFallback = boardError instanceof ApiError && boardError.status === 404;
  const score = boardData ? (member ? member.total_score : 0) : legacyFallback ? internal?.score : undefined;
  const share = boardData ? member?.share_pct : legacyFallback ? internal?.share_pct : undefined;
  const rank = boardData ? ranked?.rank : legacyFallback ? internal?.rank : undefined;
  const trend = pointsTimeline(detailData, solved);
  const recentTitle = trend.chronological ? '最近贡献' : '贡献记录（节选）';
  // The current points adapter supplies compatibility zeroes, not measurements.
  const activitySource = member ? boardData?.scoring_source : legacyHistory?.scoring_source;
  const placeholderActivity = activitySource === 'proofmesh-points'
    && displayMember?.active_minutes === 0 && displayMember.self_reported_tokens === 0
    && displayMember.assisted_handoffs === 0;
  const breakdown = contributionBreakdown(displayMember, detailData, !placeholderActivity);
  const quota = leaseProgress(detailData);
  const rateLimit = error instanceof ApiError && error.rateLimited ? error : null;
  const zero = score === 0;
  return (
    <>
      {boardError && !legacyFallback && !rateLimit ? <p role="status">暂时无法读取积分榜，请稍后再试。</p> : null}
      {!data && !error && <p role="status">正在读取积分榜…</p>}
      <dl className="account-points-totals" aria-label="积分来源">
        <div>
          <dt>内部贡献分</dt>
          <dd className="account-points-score">
            {formatScore(score)}
          </dd>
          {isPointsSeason && <dd className="hint">S1 动态奖池赛季</dd>}
        </div>
        <div>
          <dt>全站排名</dt>
          <dd>{isFiniteNumber(rank) ? `排名 #${formatInteger(rank)}` : '—'}</dd>
        </div>
        <div>
          <dt>全站贡献占比</dt>
          <dd>{isFiniteNumber(share) ? `占比 ${formatPercent(share)}` : '—'}</dd>
        </div>
        {hasHistoricalRecord && historicalSummary && (
          <div>
            <dt>历史累计贡献分</dt>
            <dd className="account-points-score">{formatScore(historicalSummary.total_score)}</dd>
            <dd className="hint">
              {isFiniteNumber(historicalSummary.rank) ? `历史排名 #${formatInteger(historicalSummary.rank)}` : '历史累计'}
              {isFiniteNumber(historicalSummary.verified_leaves)
                ? ` · ${formatInteger(historicalSummary.verified_leaves)} 叶子`
                : ''}
            </dd>
          </div>
        )}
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
      {zero && (
        hasHistoricalRecord ? (
          <p>当前 S1 新赛季暂无入账积分（历史累计贡献已保留）。<Link to="/workbench">前往工作台</Link>认领节点，参与动态奖池。</p>
        ) : (
          <p>暂无积分。<Link to="/workbench">前往工作台</Link>认领节点，开始贡献。</p>
        )
      )}
      {(boardData || detailData) && (
        <div className="account-points-grid">
          <section aria-label="贡献来源">
            <h3>{isPointsSeason ? '本赛季贡献来源' : '贡献来源'}</h3>
            {!member && historicalRanked && (breakdown.unit === '次' || breakdown.counts) && (
              <p className="hint">本赛季暂无个人记录，以下分项来自历史榜。</p>
            )}
            {breakdown.parts.length ? <ContributionChart parts={breakdown.parts} unit={breakdown.unit} />
              : <p className="hint">当前积分榜尚未提供个人贡献分项。</p>}
            {breakdown.counts && <ContributionChart parts={breakdown.counts} unit="次" />}
            {placeholderActivity ? (
              <p className="hint">当前积分榜尚未提供协助交接次数、活跃时长和自报 Token 的实测数据。</p>
            ) : displayMember && (
              <p className="hint">
                活跃 {formatInteger(displayMember.active_minutes)} 分钟 · 自报 Token {formatInteger(displayMember.self_reported_tokens)}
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
      <section aria-label={recentTitle}>
        <h3>{recentTitle}</h3>
        {trend.recent.length > 0 && !trend.chronological && (
          <p className="hint">部分记录缺少时间，无法确定先后顺序。这里只展示接口返回的部分记录。</p>
        )}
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
        ) : <p className="hint">暂无贡献明细。</p>}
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
