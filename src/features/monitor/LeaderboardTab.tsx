/* Leaderboard & Activity tab:
 *   - Aggregated self-reported token totals (`snapshot.tokens` / `leaderboard.totals`)
 *   - Member contribution leaderboard (`reads.leaderboard`, graceful 401/403 prompt)
 *   - Model & Harness efficiency tables (`snapshot.leaderboards.models` / `.harnesses`)
 *   - Recent activity feed (`snapshot.recent_activity`, never rendering `member_key`,
 *     raw `worker_id`, or unauthenticated `node_id` from verifications)
 */

import { memo, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { paths, reads } from '@/api/endpoints';
import type { LiveCompletion, LiveEfficiencyRow, LiveProverState, LiveSnapshot, LiveVerificationRun } from '@/api/live';
import type { CreditMember, Leaderboard } from '@/api/types';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { StatusId } from '@/components/StatusId';
import { formatBoardScore, formatClock, formatCompact, formatInteger, formatMillis, formatPercent } from '@/core/format';
import { normalizeProverState, PROVER_STATE_META } from '@/core/proverPresence';
import { githubBindingState, useSession } from '@/core/session';
import { QueryTime } from './QueryTime';
import { tierTone } from './types';
import { useMonitorQuery } from './useMonitorQuery';

interface RankedMember extends CreditMember {
  rank: number;
  online?: boolean;
  proverState?: LiveProverState;
}

const EMPTY_EFFICIENCY_ROWS: LiveEfficiencyRow[] = [];
const EMPTY_COMPLETIONS: LiveCompletion[] = [];
const EMPTY_VERIFICATIONS: LiveVerificationRun[] = [];

const MODEL_EFFICIENCY_COLUMNS: Array<DataColumn<LiveEfficiencyRow>> = [
  {
    key: 'model',
    header: '模型',
    mono: true,
    sortValue: (row) => row.model_id ?? '',
    render: (row) => row.model_id || '—',
  },
  {
    key: 'tier',
    header: '档位',
    sortValue: (row) => row.model_tier ?? '',
    render: (row) => (row.model_tier ? <Badge tone={tierTone(row.model_tier)}>{row.model_tier}</Badge> : '—'),
  },
  {
    key: 'leaves',
    header: '已验证叶子',
    align: 'right',
    mono: true,
    sortValue: (row) => row.verified_leaves ?? -1,
    render: (row) => formatInteger(row.verified_leaves),
  },
  {
    key: 'decomps',
    header: '采纳拆分',
    align: 'right',
    mono: true,
    hideOnMobile: true,
    sortValue: (row) => row.accepted_decompositions ?? -1,
    render: (row) => formatInteger(row.accepted_decompositions),
  },
  {
    key: 'research',
    header: '探索记录',
    align: 'right',
    mono: true,
    hideOnMobile: true,
    sortValue: (row) => row.research_events ?? -1,
    render: (row) => formatInteger(row.research_events),
  },
  {
    key: 'tokens',
    header: '自报 Token',
    align: 'right',
    mono: true,
    sortValue: (row) => row.self_reported_tokens ?? -1,
    render: (row) => formatCompact(row.self_reported_tokens),
  },
];

const HARNESS_EFFICIENCY_COLUMNS: Array<DataColumn<LiveEfficiencyRow>> = [
  {
    key: 'harness',
    header: '客户端 / Harness',
    mono: true,
    sortValue: (row) => row.harness ?? '',
    render: (row) => row.harness || '—',
  },
  {
    key: 'leaves',
    header: '已验证叶子',
    align: 'right',
    mono: true,
    sortValue: (row) => row.verified_leaves ?? -1,
    render: (row) => formatInteger(row.verified_leaves),
  },
  {
    key: 'decomps',
    header: '采纳拆分',
    align: 'right',
    mono: true,
    hideOnMobile: true,
    sortValue: (row) => row.accepted_decompositions ?? -1,
    render: (row) => formatInteger(row.accepted_decompositions),
  },
  {
    key: 'minutes',
    header: '活跃分钟',
    align: 'right',
    mono: true,
    hideOnMobile: true,
    sortValue: (row) => row.active_minutes ?? -1,
    render: (row) => formatInteger(row.active_minutes),
  },
  {
    key: 'tokens',
    header: '自报 Token',
    align: 'right',
    mono: true,
    sortValue: (row) => row.self_reported_tokens ?? -1,
    render: (row) => formatCompact(row.self_reported_tokens),
  },
];

const SnapshotEfficiencyAndActivity = memo(function SnapshotEfficiencyAndActivity({
  modelRows,
  harnessRows,
  completions,
  verifications,
}: {
  modelRows: LiveEfficiencyRow[];
  harnessRows: LiveEfficiencyRow[];
  completions: LiveCompletion[];
  verifications: LiveVerificationRun[];
}) {
  return (
    <>
      {/* 3. Model & Harness efficiency */}
      <section className="card" aria-labelledby="model-efficiency-heading">
        <div className="section-head">
          <h2 id="model-efficiency-heading">模型效率榜</h2>
          <span className="card-meta">{formatInteger(modelRows.length)} 个模型</span>
        </div>
        <DataTable
          rows={modelRows}
          columns={MODEL_EFFICIENCY_COLUMNS}
          rowKey={(row) => row.model_id ?? `model-${row.verified_leaves ?? 0}`}
          label="模型效率榜"
          pageSize={10}
          empty="暂无模型效率统计"
        />
      </section>

      <section className="card" aria-labelledby="harness-efficiency-heading">
        <div className="section-head">
          <h2 id="harness-efficiency-heading">客户端 / Harness 效率榜</h2>
          <span className="card-meta">{formatInteger(harnessRows.length)} 种客户端</span>
        </div>
        <DataTable
          rows={harnessRows}
          columns={HARNESS_EFFICIENCY_COLUMNS}
          rowKey={(row) => row.harness ?? `harness-${row.verified_leaves ?? 0}`}
          label="客户端效率榜"
          pageSize={10}
          empty="暂无客户端效率统计"
        />
      </section>

      {/* 4. Recent activity (strictly aggregate/non-identifying) */}
      <div className="split">
        <section className="card" aria-labelledby="recent-completions-heading">
          <div className="section-head">
            <h2 id="recent-completions-heading">近期成果动态</h2>
            <span className="card-meta">{formatInteger(completions.length)} 条</span>
          </div>
          {completions.length ? (
            <ul className="activity-list">
              {completions.map((item, index) => (
                <li key={`${item.task_id ?? 'c'}-${item.ended_at ?? index}-${index}`} className="activity-item">
                  <div className="activity-main">
                    <Badge tone={item.outcome === 'VERIFIED' ? 'flesh' : 'skin'}>
                      {item.outcome === 'VERIFIED' ? '已验证' : item.outcome === 'DECOMPOSED' ? '已拆分' : item.outcome || '已完成'}
                    </Badge>
                    {item.task_id ? <span className="mono-text">{item.task_id}</span> : null}
                    {item.model_id ? <span className="muted">{item.model_id}</span> : null}
                  </div>
                  <div className="activity-meta">
                    {item.harness ? <span>{item.harness}</span> : null}
                    {typeof item.reported_total_tokens === 'number' ? (
                      <span>{formatCompact(item.reported_total_tokens)} tok</span>
                    ) : null}
                    {typeof item.ended_at === 'number' ? <span>{formatClock(item.ended_at)}</span> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">暂无近期成果记录</p>
          )}
        </section>

        <section className="card" aria-labelledby="recent-verifications-heading">
          <div className="section-head">
            <h2 id="recent-verifications-heading">近期验证记录</h2>
            <span className="card-meta">{formatInteger(verifications.length)} 条</span>
          </div>
          {verifications.length ? (
            <ul className="activity-list">
              {verifications.map((run, index) => (
                <li key={`${run.run_id ?? 'v'}-${index}`} className="activity-item">
                  <div className="activity-main">
                    <Badge tone={run.ok ? 'flesh' : 'pit'}>{run.ok ? '通过' : '失败'}</Badge>
                    {run.tier ? <Badge tone="muted">{run.tier}</Badge> : null}
                    {run.task_id ? <span className="mono-text">{run.task_id}</span> : null}
                  </div>
                  <div className="activity-meta">
                    {run.backend ? <span>{run.backend}</span> : null}
                    <span>{formatMillis(run.duration_ms)}</span>
                    {typeof run.peak_rss_mb === 'number' && Number.isFinite(run.peak_rss_mb) && run.peak_rss_mb >= 0 ? (
                      <span title="本次任务的峰值常驻内存（RSS），不代表机器总内存或可用内存">
                        任务峰值内存 {run.peak_rss_mb.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} MiB
                      </span>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">暂无近期验证记录</p>
          )}
        </section>
      </div>
    </>
  );
});

export function LeaderboardTab({ snapshot, active, failed, retry }: {
  snapshot: LiveSnapshot | null;
  active: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const { client, authEpoch, bootstrap, bootstrapReady, canOpenWorkbench, memberId } = useSession();
  const canReadBoard = bootstrapReady && canOpenWorkbench;
  const githubUnbound = githubBindingState(bootstrap) === 'unbound';

  const [boardScope, setBoardScope] = useState<'season' | 'historical'>('season');
  const [hasDualBoardsSeen, setHasDualBoardsSeen] = useState(false);

  const leaderboardQuery = useMonitorQuery<Leaderboard>({
    key: canReadBoard ? `monitor-leaderboard:${authEpoch}` : null,
    enabled: active && (boardScope === 'season' || !hasDualBoardsSeen),
    fetcher: (signal) => reads.leaderboard(client, signal),
  });

  const hasDualBoards = leaderboardQuery.data?.historical_available === true;
  if (hasDualBoards && !hasDualBoardsSeen) setHasDualBoardsSeen(true);
  const activeScope: 'season' | 'historical' = hasDualBoards && boardScope === 'historical' ? 'historical' : 'season';

  const historicalQuery = useMonitorQuery<Leaderboard>({
    key: canReadBoard && activeScope === 'historical' ? `monitor-leaderboard-historical:${authEpoch}` : null,
    enabled: active && activeScope === 'historical',
    fetcher: async (signal) => {
      const board = await reads.historicalLeaderboard(client, signal);
      if (board?.scoring_source === 'proofmesh-points') {
        throw new Error('当前 Host 尚未支持历史总贡献榜按需查询');
      }
      return board;
    },
  });

  const activeBoardQuery = activeScope === 'historical' ? historicalQuery : leaderboardQuery;
  const unauthorized =
    (bootstrapReady && !canReadBoard) ||
    (leaderboardQuery.error instanceof ApiError && leaderboardQuery.error.unauthorized) ||
    (activeScope === 'historical' && historicalQuery.error instanceof ApiError && historicalQuery.error.unauthorized);
  const leaderboardLoading =
    !bootstrapReady || (canReadBoard && !activeBoardQuery.data && !activeBoardQuery.error);

  const tokens = useMemo(() => {
    const snap = snapshot?.tokens;
    const totals = unauthorized ? undefined : leaderboardQuery.data?.totals;
    return {
      total: snap?.self_reported_total ?? totals?.self_reported_total,
      input: snap?.self_reported_input ?? totals?.self_reported_input,
      output: snap?.self_reported_output ?? totals?.self_reported_output,
      exploration: snap?.self_reported_exploration ?? totals?.self_reported_exploration,
    };
  }, [snapshot, leaderboardQuery.data, unauthorized]);

  const presenceByMember = useMemo(() => {
    const presence = new Map<string, boolean>();
    for (const member of snapshot?.leaderboards?.members ?? []) {
      if (typeof member.online === 'boolean') presence.set(member.member, member.online);
    }
    return presence;
  }, [snapshot]);

  const proverStateByMember = useMemo(() => {
    const states = new Map<string, LiveProverState>();
    if (!canReadBoard) return states;
    for (const member of snapshot?.online?.provers?.members ?? []) {
      const state = normalizeProverState(member.state);
      if (member.member && state) states.set(member.member, state);
    }
    return states;
  }, [snapshot, canReadBoard]);

  const seasonMembers = leaderboardQuery.data?.members ?? [];
  const historicalCount =
    historicalQuery.data?.members.length ??
    (typeof leaderboardQuery.data?.historical_members_total === 'number'
      ? leaderboardQuery.data.historical_members_total
      : null);
  const activeRawMembers = activeBoardQuery.data?.members ?? [];
  const activeFormula = activeBoardQuery.data?.scoring_formula;

  const rankedMembers = useMemo<RankedMember[]>(
    () =>
      activeRawMembers.map((item, index) => {
        const online = presenceByMember.has(item.member)
          ? presenceByMember.get(item.member)
          : typeof item.online === 'boolean'
            ? item.online
            : undefined;
        const proverState = online !== false ? proverStateByMember.get(item.member) : undefined;
        return {
          ...item,
          rank: index + 1,
          online,
          proverState,
        };
      }),
    [activeRawMembers, presenceByMember, proverStateByMember],
  );

  const hasOnlinePresence = useMemo(
    () => rankedMembers.some((row) => typeof row.online === 'boolean'),
    [rankedMembers],
  );
  const onlineCount = useMemo(
    () => rankedMembers.filter((row) => row.online === true).length,
    [rankedMembers],
  );
  const [onlineOnly, setOnlineOnly] = useState(false);

  useEffect(() => {
    if (!hasOnlinePresence) setOnlineOnly(false);
  }, [hasOnlinePresence]);

  const onlineFilterActive = onlineOnly && hasOnlinePresence;
  const visibleMembers = useMemo(
    () => (onlineFilterActive ? rankedMembers.filter((row) => row.online === true) : rankedMembers),
    [rankedMembers, onlineFilterActive],
  );

  const memberColumns = useMemo<Array<DataColumn<RankedMember>>>(
    () => [
      {
        key: 'rank',
        header: '#',
        mono: true,
        width: '52px',
        sortValue: (row) => row.rank,
        render: (row) => formatInteger(row.rank),
      },
      {
        key: 'member',
        header: '成员',
        mono: true,
        sortValue: (row) => row.member,
        render: (row) => {
          const handle =
            typeof row.online === 'boolean' ? (
              <StatusId id={row.member} online={row.online} />
            ) : (
              row.member
            );
          const isSelf = Boolean(memberId && row.member.toLowerCase() === memberId.toLowerCase());
          const entryNode =
            row.profile_public === true || isSelf ? (
              <Link
                className="leaderboard-member-link"
                to={`/contributors/${encodeURIComponent(row.member)}`}
                title={isSelf ? '查看我的个人主页' : '查看贡献者主页'}
              >
                {handle}
              </Link>
            ) : (
              handle
            );
          if (!row.proverState) return entryNode;
          const meta = PROVER_STATE_META[row.proverState];
          return (
            <span className="member-status-cell">
              {entryNode}
              <Badge tone={meta.tone} title={meta.hint}>
                {meta.label}
              </Badge>
            </span>
          );
        },
      },
      {
        key: 'score',
        header: '得分',
        align: 'right',
        mono: true,
        sortValue: (row) => row.total_score,
        render: (row) => formatBoardScore(row.total_score),
      },
      {
        key: 'share',
        header: '占比',
        align: 'right',
        mono: true,
        sortValue: (row) => row.share_pct,
        render: (row) => formatPercent(row.share_pct),
      },
      {
        key: 'leaves',
        header: '已验证叶子',
        align: 'right',
        mono: true,
        sortValue: (row) => row.verified_leaves,
        render: (row) => formatInteger(row.verified_leaves),
      },
      {
        key: 'decomps',
        header: '采纳拆分',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.accepted_decompositions,
        render: (row) => formatInteger(row.accepted_decompositions),
      },
      {
        key: 'handoffs',
        header: '协助交接',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.assisted_handoffs,
        render: (row) => formatInteger(row.assisted_handoffs),
      },
      {
        key: 'minutes',
        header: '活跃分钟',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.active_minutes,
        render: (row) => formatInteger(row.active_minutes),
      },
      {
        key: 'tokens',
        header: '自报 Token',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.self_reported_tokens,
        render: (row) => formatCompact(row.self_reported_tokens),
      },
    ],
    [memberId],
  );

  const modelRows = snapshot?.leaderboards?.models ?? EMPTY_EFFICIENCY_ROWS;
  const harnessRows = snapshot?.leaderboards?.harnesses ?? EMPTY_EFFICIENCY_ROWS;
  const completions = snapshot?.recent_activity?.recent_completions ?? EMPTY_COMPLETIONS;
  const verifications = snapshot?.recent_activity?.recent_verifications ?? EMPTY_VERIFICATIONS;

  const tokenParts = [
    { key: 'input', label: '会话输入', value: tokens.input ?? 0, tone: 'flesh' },
    { key: 'output', label: '会话输出', value: tokens.output ?? 0, tone: 'skin' },
    { key: 'exploration', label: '协同探索', value: tokens.exploration ?? 0, tone: 'pit' },
  ].filter((part) => part.value > 0);

  return (
    <div className="tab-section">
      {/* 1. Token summary */}
      <section className="card" aria-labelledby="token-summary-heading">
        <div className="section-head">
          <div>
            <h2 id="token-summary-heading">聚合 Token 统计</h2>
            <p className="section-intro">由在线 Agent 自报汇总的集群计算 Token 用量。</p>
          </div>
        </div>
        <dl className="stats">
          <div className="stat stat-emphasis">
            <dt>总自报 Token</dt>
            <dd>
              <span className="stat-value">{formatCompact(tokens.total)}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>会话输入</dt>
            <dd>
              <span className="stat-value">{formatCompact(tokens.input)}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>会话输出</dt>
            <dd>
              <span className="stat-value">{formatCompact(tokens.output)}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>协同探索</dt>
            <dd>
              <span className="stat-value">{formatCompact(tokens.exploration)}</span>
            </dd>
          </div>
        </dl>
        {tokenParts.length ? (
          <figure className="token-breakdown">
            <div className="token-bar" aria-hidden="true">
              {tokenParts.map((part) => (
                <span key={part.key} data-tone={part.tone} style={{ flexGrow: part.value }} />
              ))}
            </div>
            <figcaption>
              <ul className="legend">
                {tokenParts.map((part) => (
                  <li key={part.key} data-tone={part.tone}>
                    {part.label} {formatCompact(part.value)}
                  </li>
                ))}
              </ul>
            </figcaption>
          </figure>
        ) : null}
      </section>

      {/* 2. Member leaderboard */}
      <section className="card" aria-labelledby="member-leaderboard-heading">
        <div className="section-head">
          <div>
            <h2 id="member-leaderboard-heading">贡献者排行榜</h2>
            {!unauthorized && <QueryTime source="贡献分" query={activeBoardQuery} />}
            <p className="section-intro">
              {hasDualBoards
                ? activeScope === 'season'
                  ? 'S1 动态奖池赛季榜（自启用动态激励引擎起按 3 小时锁价实时结算）；过往累计战绩可切换至「历史总贡献榜」查看。'
                  : '历史总贡献榜（汇总全站所有历史已验证叶子、采纳拆解与协助交接的累计贡献）。'
                : '基于已验证叶子、采纳拆解与协助交接计算的规范成员贡献。在线状态来自集群快照。'}
            </p>
            {!unauthorized && (!leaderboardQuery.error || leaderboardQuery.data) ? (
              <ul className="legend leaderboard-legend" aria-label="在线状态图例">
                <li data-status="online">绿色 = 在线</li>
                <li data-status="offline">红色 = 离线</li>
                {hasOnlinePresence ? (
                  <li className="leaderboard-legend-count">当前在线 {formatInteger(onlineCount)} 人</li>
                ) : !leaderboardLoading ? (
                  <li className="leaderboard-legend-note">实时在线状态暂不可用</li>
                ) : null}
              </ul>
            ) : null}
          </div>
          {!unauthorized && leaderboardQuery.data ? (
            <span className="card-meta">
              已合并 {formatInteger(leaderboardQuery.data.tasks_merged)} / {formatInteger(leaderboardQuery.data.tasks_total)} 任务
            </span>
          ) : null}
        </div>

        {!unauthorized && hasDualBoards ? (
          <div className="filter-pills" role="group" aria-label="排行榜口径">
            <button
              type="button"
              className="filter-pill"
              aria-pressed={activeScope === 'season'}
              onClick={() => setBoardScope('season')}
            >
              S1 动态积分榜
              <span className="filter-pill-count">{formatInteger(seasonMembers.length)}</span>
            </button>
            <button
              type="button"
              className="filter-pill"
              aria-pressed={activeScope === 'historical'}
              onClick={() => setBoardScope('historical')}
            >
              历史总贡献榜
              {historicalCount !== null ? (
                <span className="filter-pill-count">{formatInteger(historicalCount)}</span>
              ) : null}
            </button>
          </div>
        ) : null}

        {unauthorized ? (
          <div className="auth-callout" role="status">
            <p>
              {githubUnbound
                ? `GitHub 已登录为 ${bootstrap.github_username}，但尚未绑定 ProofMesh 成员身份；请先完成加入团队。`
                : '当前 Host 要求登录后查看贡献者排行榜。'}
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
              ) : null}
              {!githubUnbound ? (
                <Link className="button button-small" to="/join">
                  前往接入页
                </Link>
              ) : null}
            </div>
          </div>
        ) : activeBoardQuery.error && !activeBoardQuery.data ? (
          <div className="empty-state" role="alert">
            <p>暂时无法读取排行榜：{errorMessage(activeBoardQuery.error)}</p>
            <button type="button" className="button button-small" disabled={activeBoardQuery.loading} onClick={activeBoardQuery.refresh}>
              重试
            </button>
          </div>
        ) : (
          <>
            <DataTable
              rows={visibleMembers}
              columns={memberColumns}
              rowKey={(row) => row.member}
              label="贡献者排行榜"
              searchable
              searchPlaceholder="搜索成员…"
              searchText={(row) => row.member}
              loading={leaderboardLoading}
              pageSize={10}
              filterKey={`${activeScope}:${onlineFilterActive ? 'online' : 'all'}`}
              empty={
                onlineFilterActive
                  ? onlineCount === 0
                    ? '当前暂无在线成员'
                    : '未找到符合条件的在线成员'
                  : activeScope === 'season' && hasDualBoards
                    ? '当前 S1 赛季暂无入账记录，可切换至「历史总贡献榜」查看过往贡献'
                    : '暂无成员排行数据'
              }
              toolbar={
                <button
                  type="button"
                  className="filter-pill"
                  aria-pressed={onlineFilterActive}
                  disabled={!hasOnlinePresence}
                  title={hasOnlinePresence ? undefined : '实时在线状态暂不可用'}
                  onClick={() => setOnlineOnly((current) => !current)}
                >
                  只看在线
                </button>
              }
            />
            {activeFormula ? (
              <details className="formula-details">
                <summary>查看计分公式</summary>
                <pre className="formula-code">{activeFormula}</pre>
              </details>
            ) : null}
          </>
        )}
      </section>

      {!snapshot ? (
        failed ? (
          <div className="card empty-state" role="alert">
            <p>模型和客户端效率、近期活动读取失败。</p>
            <button type="button" className="button button-small" onClick={retry}>重试读取模型与近期活动</button>
          </div>
        ) : <p role="status">正在读取模型和客户端效率、近期活动…</p>
      ) : (
        <SnapshotEfficiencyAndActivity
          modelRows={modelRows}
          harnessRows={harnessRows}
          completions={completions}
          verifications={verifications}
        />
      )}
    </div>
  );
}
