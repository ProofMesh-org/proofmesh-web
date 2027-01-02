/* Visitor-safe contributor profile display (#347 / #348). */

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { GithubAvatar } from '@/components/GithubAvatar';
import { ArrowIcon } from '@/components/icons';
import { Badge } from '@/components/ui';
import { formatBoardScore, formatDateTime, formatInteger, formatPercent } from '@/core/format';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import {
  PROFILE_NO_DATA,
  sliceTrendWindow,
  type ProfileAchievement,
  type ProfileViewData,
} from '@/core/profile';

export interface ProfileViewProps {
  profile: ProfileViewData;
  canLinkProofs: boolean;
  isVisitorPreview?: boolean;
  onExportHtml?: () => void;
}

function formatMetricNumber(value: number | null, formatter: (n: number) => string): string {
  return value === null ? PROFILE_NO_DATA : formatter(value);
}

export function ProfileView({
  profile,
  canLinkProofs,
  isVisitorPreview = false,
  onExportHtml,
}: ProfileViewProps) {
  const [rangeDays, setRangeDays] = useState<7 | 30>(7);
  const rangeTabsRef = useSlidingIndicator<HTMLDivElement>(rangeDays);

  const trend = useMemo(
    () => sliceTrendWindow(profile.daily, rangeDays, profile.updatedAt * 1000),
    [profile.daily, rangeDays, profile.updatedAt],
  );

  const scoreText = formatMetricNumber(profile.metrics.totalScore, formatBoardScore);
  const proofsText = formatMetricNumber(profile.metrics.completedProofs, formatInteger);
  const activeDaysText =
    profile.metrics.activeDays === null ? PROFILE_NO_DATA : `${formatInteger(profile.metrics.activeDays)} 天`;
  const rankText =
    profile.metrics.rank === null ? PROFILE_NO_DATA : `#${formatInteger(profile.metrics.rank)}`;
  const rankSub =
    profile.metrics.rank !== null && profile.metrics.boardLabel
      ? `${profile.metrics.boardLabel}${profile.metrics.sharePct !== null ? ` · 占比 ${formatPercent(profile.metrics.sharePct)}` : ''}`
      : null;

  return (
    <div className="profile-view">
      {isVisitorPreview ? (
        <div className="notice profile-preview-banner" role="status">
          当前为访客视角预览（仅展示公开资料与授权可见的证明成果，不含令牌、设备与账户管理信息）。
        </div>
      ) : null}

      <section className="card profile-hero-card" aria-label="贡献者资料">
        <div className="profile-hero">
          <GithubAvatar
            login={profile.githubLogin || profile.memberId}
            size={64}
            className="avatar profile-avatar"
          />
          <div className="profile-hero-main">
            <div className="profile-hero-title">
              <h2>{profile.displayName}</h2>
              <span className="profile-handle">@{profile.memberId}</span>
              {profile.online === true ? <Badge tone="flesh">在线</Badge> : null}
              {!isVisitorPreview ? (
                <Badge tone={profile.isPublic ? 'skin' : 'muted'}>
                  {profile.isPublic ? '已公开' : '仅本人可见'}
                </Badge>
              ) : null}
            </div>
            {profile.bio ? <p className="profile-bio">{profile.bio}</p> : null}
            <div className="profile-meta-row">
              {profile.roles.length > 0 ? (
                <div className="profile-roles" aria-label="成员角色">
                  {profile.roles.map((role) => (
                    <Badge key={role} tone="muted">
                      {role}
                    </Badge>
                  ))}
                </div>
              ) : null}
              <span className="card-meta">数据更新于 {formatDateTime(profile.updatedAt)}</span>
            </div>
          </div>
          {onExportHtml ? (
            <div className="profile-hero-actions">
              <button type="button" className="button button-small button-quiet" onClick={onExportHtml}>
                导出本地 HTML
              </button>
            </div>
          ) : null}
        </div>

        <dl className="stats profile-stats" aria-label="贡献数据概览">
          <div className="stat">
            <dt>个人积分</dt>
            <dd>
              <span className="stat-value">{scoreText}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>完成证明</dt>
            <dd>
              <span className="stat-value">{proofsText}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>活跃天数</dt>
            <dd>
              <span className="stat-value">{activeDaysText}</span>
            </dd>
          </div>
          {profile.showRank || !isVisitorPreview ? (
            <div className="stat">
              <dt>当前排名</dt>
              <dd>
                <span className="stat-value">{rankText}</span>
                {rankSub ? <small>{rankSub}</small> : null}
              </dd>
            </div>
          ) : null}
        </dl>
      </section>

      {profile.showTrend || !isVisitorPreview ? (
        <section className="card profile-trend-card" aria-labelledby="profile-trend-heading">
          <div className="card-head profile-card-head">
            <h2 id="profile-trend-heading">贡献趋势</h2>
            <div ref={rangeTabsRef} className="profile-range-tabs sliding-tabs" role="group" aria-label="贡献趋势时间范围">
              <span className="sliding-indicator" aria-hidden="true" />
              <button
                type="button"
                className="profile-range-btn"
                aria-pressed={rangeDays === 7}
                onClick={() => setRangeDays(7)}
              >
                近 7 天
              </button>
              <button
                type="button"
                className="profile-range-btn"
                aria-pressed={rangeDays === 30}
                onClick={() => setRangeDays(30)}
              >
                近 30 天
              </button>
            </div>
          </div>

          <div className="profile-trend-summary" role="status">
            <span>
              近 {rangeDays} 天累计：
              <strong>
                {trend.windowTotal === null
                  ? PROFILE_NO_DATA
                  : `${formatBoardScore(trend.windowTotal)} ${profile.dailyUnit}`}
              </strong>
            </span>
            <span>
              区间活跃：
              <strong>{trend.activeDays === null ? PROFILE_NO_DATA : `${formatInteger(trend.activeDays)} 天`}</strong>
            </span>
            <span>
              单日峰值：
              <strong>
                {trend.peakValue === null
                  ? PROFILE_NO_DATA
                  : `${formatBoardScore(trend.peakValue)} ${profile.dailyUnit}`}
              </strong>
            </span>
          </div>

          {trend.hasData ? (
            <TrendSvgChart
              days={trend.days}
              peakValue={trend.peakValue ?? 0}
              rangeDays={rangeDays}
              unit={profile.dailyUnit}
            />
          ) : (
            <p className="hint">暂无趋势数据。</p>
          )}
        </section>
      ) : null}

      {profile.featured.length > 0 ? (
        <section className="card" aria-labelledby="profile-featured-heading">
          <div className="card-head profile-card-head">
            <h2 id="profile-featured-heading">代表成果</h2>
            <span className="card-meta">{formatInteger(profile.featured.length)} 项</span>
          </div>
          <div className="profile-ach-list">
            {profile.featured.map((item) => (
              <AchievementRow key={`feat-${item.key}`} item={item} canLinkProofs={canLinkProofs} />
            ))}
          </div>
        </section>
      ) : null}

      <section className="card" aria-labelledby="profile-recent-heading">
        <div className="card-head profile-card-head">
          <h2 id="profile-recent-heading">近期参与证明</h2>
          <span className="card-meta">{formatInteger(profile.achievements.length)} 条</span>
        </div>
        {profile.achievements.length > 0 ? (
          <div className="profile-ach-list">
            {profile.achievements.map((item) => (
              <AchievementRow key={item.key} item={item} canLinkProofs={canLinkProofs} />
            ))}
          </div>
        ) : (
          <p className="hint">暂无近期参与的证明记录。</p>
        )}
      </section>
    </div>
  );
}

function TrendSvgChart({
  days,
  peakValue,
  rangeDays,
  unit,
}: {
  days: Array<{ day: string; shortLabel: string; value: number; hasEntry: boolean }>;
  peakValue: number;
  rangeDays: 7 | 30;
  unit: string;
}) {
  const width = rangeDays <= 7 ? 420 : 560;
  const height = 152;
  const padX = 14;
  const padTop = 14;
  const padBottom = 26;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const maxV = peakValue > 0 ? peakValue : 1;
  const step = plotW / days.length;
  const barW = Math.max(6, Math.min(28, step * 0.54));
  const labelEvery = rangeDays <= 7 ? 1 : 5;

  return (
    <div className="profile-chart-wrap">
      <svg
        className="profile-chart-svg"
        data-wide={rangeDays > 7 ? 'true' : 'false'}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`近 ${rangeDays} 天贡献趋势图`}
      >
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={width - padX}
          y2={padTop + plotH}
          stroke="var(--line-strong)"
          strokeWidth="1"
        />
        <line
          x1={padX}
          y1={padTop + plotH / 2}
          x2={width - padX}
          y2={padTop + plotH / 2}
          stroke="var(--line)"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        {days.map((pt, index) => {
          const x = padX + index * step + (step - barW) / 2;
          const h = pt.value > 0 ? Math.max(4, (pt.value / maxV) * plotH) : 2;
          const y = padTop + plotH - h;
          const showLabel = index % labelEvery === 0 || index === days.length - 1;
          return (
            <g key={pt.day}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={h}
                rx={3}
                fill={pt.value > 0 ? 'var(--bar-pass)' : 'var(--bar-idle)'}
              >
                <title>
                  {pt.day}: {formatBoardScore(pt.value)} {unit}
                </title>
              </rect>
              {showLabel ? (
                <text
                  x={x + barW / 2}
                  y={height - 6}
                  textAnchor="middle"
                  fill="var(--subtle)"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                >
                  {pt.shortLabel}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function AchievementRow({
  item,
  canLinkProofs,
}: {
  item: ProfileAchievement;
  canLinkProofs: boolean;
}) {
  const title = item.taskTitle ? `${item.taskTitle} (${item.taskId})` : item.taskId;
  const scoreText = item.score === null ? PROFILE_NO_DATA : `${formatBoardScore(item.score)} 分`;
  const timeText = item.completedAt ? formatDateTime(item.completedAt) : PROFILE_NO_DATA;

  return (
    <details className="profile-ach-item">
      <summary className="profile-ach-summary">
        <span className="profile-ach-main">
          <span className="profile-ach-task">{title}</span>
          <span className="profile-ach-node">{item.nodeId}</span>
        </span>
        <span className="profile-ach-right">
          <Badge tone="flesh">{item.sourceLabel}</Badge>
          <span className="profile-ach-score">{scoreText}</span>
        </span>
      </summary>
      <div className="profile-ach-body">
        <dl className="profile-ach-detail">
          <div>
            <dt>任务名称 / ID</dt>
            <dd className="mono-text">{title}</dd>
          </div>
          <div>
            <dt>证明节点</dt>
            <dd className="mono-text">{item.nodeId}</dd>
          </div>
          <div>
            <dt>完成时间</dt>
            <dd className="mono-text">{timeText}</dd>
          </div>
          <div>
            <dt>贡献明细</dt>
            <dd>
              {item.sourceLabel} · {scoreText}
            </dd>
          </div>
        </dl>
        {canLinkProofs ? (
          <Link className="text-link" to={`/workbench/${encodeURIComponent(item.taskId)}`}>
            查看证明详情
            <ArrowIcon />
          </Link>
        ) : null}
      </div>
    </details>
  );
}
