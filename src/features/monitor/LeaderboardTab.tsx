/* Leaderboard & Activity tab:
 *   - Aggregated self-reported token totals (`snapshot.tokens` / `leaderboard.totals`)
 *   - Member contribution leaderboard (`reads.leaderboard`, graceful 401/403 prompt)
 *   - Model & Harness totals from the snapshot or the authorized board
 *   - Recent activity feed (`snapshot.recent_activity`, never rendering `member_key`,
 *     raw `worker_id`, or unauthenticated `node_id` from verifications)
 */

import { memo, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { reads } from '@/api/endpoints';
import type { LiveCompletion, LiveEfficiencyRow, LiveProverState, LiveSnapshot, LiveVerificationRun } from '@/api/live';
import type { CreditMember, Leaderboard } from '@/api/types';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { StatusId } from '@/components/StatusId';
import { formatBoardScore, formatClock, formatCompact, formatInteger, formatMillis, formatPercent, NOT_REPORTED } from '@/core/format';
import { normalizeProverState, PROVER_STATE_META } from '@/core/proverPresence';
import { useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { MonitorAccess } from './MonitorAccess';
import { QueryTime } from './QueryTime';
import { tierTone } from './types';
import { useMonitorQuery } from './useMonitorQuery';

// The board endpoint can include public aggregates and its own presence flags.
// Older versions only return scores. Never infer official ranks from array indexes.
type HostBoard = Omit<Leaderboard, 'members'> & {
  members: Array<CreditMember & { online?: boolean; rank?: number }>;
  models?: LiveEfficiencyRow[];
  harnesses?: LiveEfficiencyRow[];
};

interface RankedMember extends CreditMember {
  position: number;
  rank?: number;
  online?: boolean;
  proverState?: LiveProverState;
}

function boardRows(members: HostBoard['members'], snapshot: LiveSnapshot | null) {
  const presence = new Map<string, boolean | undefined>();
  for (const member of snapshot?.leaderboards?.members ?? []) {
    if (typeof member.online !== 'boolean') continue;
    const conflict = presence.has(member.member) && presence.get(member.member) !== member.online;
    presence.set(member.member, conflict ? undefined : member.online);
  }
  const states = new Map<string, LiveProverState>();
  for (const member of snapshot?.online?.provers?.members ?? []) {
    const state = normalizeProverState(member.state);
    if (member.member && state) states.set(member.member, state);
  }
  let fromBoard = 0;
  let fromSnapshot = 0;
  let onlineCount = 0;
  let disagreements = 0;
  let hasRanks = false;
  const rows: RankedMember[] = members.map((item, index) => {
    const live = presence.get(item.member);
    const reported = typeof item.online === 'boolean';
    const online = reported ? item.online : live;
    if (reported) fromBoard++;
    else if (live != null) fromSnapshot++;
    if (online) onlineCount++;
    if (reported && live != null && item.online !== live) disagreements++;
    const rank = item.rank != null && Number.isSafeInteger(item.rank) && item.rank > 0 ? item.rank : undefined;
    if (rank != null) hasRanks = true;
    return {
      ...item,
      position: index + 1,
      rank,
      online,
      proverState: online && live === true ? states.get(item.member) : undefined,
    };
  });
  return { rows, fromBoard, fromSnapshot, onlineCount, disagreements, hasRanks };
}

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

const SnapshotEfficiency = memo(function SnapshotEfficiency({
  modelRows, harnessRows, modelSource, harnessSource, reportMissing,
}: {
  modelRows?: LiveEfficiencyRow[];
  harnessRows?: LiveEfficiencyRow[];
  modelSource: string;
  harnessSource: string;
  reportMissing: boolean;
}) {
  return (
    <>
      {reportMissing && (!modelRows || !harnessRows) && (
        <p className="hint">
          本次未上报{!modelRows && !harnessRows ? '模型与客户端' : !modelRows ? '模型' : '客户端'}贡献统计。
        </p>
      )}
      {modelRows && (
        <section className="card" aria-labelledby="model-efficiency-heading">
          <div className="section-head">
            <h2 id="model-efficiency-heading">模型贡献统计</h2>
            <span className="card-meta">{modelSource} · {formatInteger(modelRows.length)} 个模型</span>
          </div>
          <DataTable
            rows={modelRows}
            columns={MODEL_EFFICIENCY_COLUMNS}
            rowKey={(row) => row.model_id ?? `model-${row.verified_leaves ?? 0}`}
            label="模型贡献统计"
            pageSize={10}
            empty="本次未返回模型统计"
          />
        </section>
      )}

      {harnessRows && (
        <section className="card" aria-labelledby="harness-efficiency-heading">
          <div className="section-head">
            <h2 id="harness-efficiency-heading">客户端贡献统计</h2>
            <span className="card-meta">{harnessSource} · {formatInteger(harnessRows.length)} 种客户端</span>
          </div>
          <DataTable
            rows={harnessRows}
            columns={HARNESS_EFFICIENCY_COLUMNS}
            rowKey={(row) => row.harness ?? `harness-${row.verified_leaves ?? 0}`}
            label="客户端贡献统计"
            pageSize={10}
            empty="本次未返回客户端统计"
          />
        </section>
      )}
    </>
  );
});

const SnapshotActivity = memo(function SnapshotActivity({ completions, verifications }: {
  completions?: LiveCompletion[];
  verifications?: LiveVerificationRun[];
}) {
  return (
    <>
      {/* 4. Recent activity (strictly aggregate/non-identifying) */}
      <div className="split">
        <section className="card" aria-labelledby="recent-completions-heading">
          <div className="section-head">
            <h2 id="recent-completions-heading">近期成果动态</h2>
            {completions && <span className="card-meta">{formatInteger(completions.length)} 条</span>}
          </div>
          {completions?.length ? (
            <ul className="activity-list">
              {completions.map((item, index) => (
                <li key={`${item.task_id ?? 'c'}-${item.ended_at ?? index}-${index}`} className="activity-item">
                  <div className="activity-main">
                    <Badge tone={item.outcome === 'VERIFIED' ? 'flesh' : item.outcome === 'DECOMPOSED' ? 'skin' : 'muted'}>
                      {item.outcome === 'VERIFIED' ? '已验证' : item.outcome === 'DECOMPOSED' ? '已拆分' : item.outcome || NOT_REPORTED}
                    </Badge>
                    {item.task_id ? <Link className="mono-text" to={`/workbench/${encodeURIComponent(item.task_id)}`}>{item.task_id}</Link> : null}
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
            <p className="muted">{completions ? '暂无近期成果记录' : '近期成果未上报'}</p>
          )}
        </section>

        <section className="card" aria-labelledby="recent-verifications-heading">
          <div className="section-head">
            <h2 id="recent-verifications-heading">近期验证记录</h2>
            {verifications && <span className="card-meta">{formatInteger(verifications.length)} 条</span>}
          </div>
          {verifications?.length ? (
            <ul className="activity-list">
              {verifications.map((run, index) => (
                <li key={`${run.run_id ?? 'v'}-${index}`} className="activity-item">
                  <div className="activity-main">
                    <Badge tone={run.ok === true ? 'flesh' : run.ok === false ? 'pit' : 'muted'}>{run.ok === true ? '通过' : run.ok === false ? '失败' : NOT_REPORTED}</Badge>
                    {run.tier ? <Badge tone="muted">{run.tier}</Badge> : null}
                    {run.task_id ? <Link className="mono-text" to={`/workbench/${encodeURIComponent(run.task_id)}`}>{run.task_id}</Link> : null}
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
            <p className="muted">{verifications ? '暂无近期验证记录' : '近期验证未上报'}</p>
          )}
        </section>
      </div>
    </>
  );
});

export const LeaderboardTab = memo(function LeaderboardTab({ snapshot, active, failed, retry }: {
  snapshot: LiveSnapshot | null;
  active: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const { client, authEpoch, bootstrapReady, canOpenWorkbench, connected, memberId } = useSessionAccess();
  const canReadBoard = bootstrapReady && canOpenWorkbench;

  const leaderboardQuery = useMonitorQuery<HostBoard>({
    key: canReadBoard ? `monitor-leaderboard:${authEpoch}:${connected}` : null,
    enabled: active,
    fetcher: (signal) => reads.leaderboard(client, signal),
  });

  const [boardScope, setBoardScope] = useState<'season' | 'historical'>('season');
  const hasDualBoards = leaderboardQuery.data?.historical_available === true;
  const activeScope: 'season' | 'historical' = hasDualBoards && boardScope === 'historical' ? 'historical' : 'season';
  const scopeTabsRef = useSlidingIndicator<HTMLDivElement>(activeScope);

  const historicalQuery = useMonitorQuery<HostBoard>({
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

  const board = !unauthorized && canReadBoard ? activeBoardQuery.data : null;
  const seasonMembers = leaderboardQuery.data?.members ?? [];
  const historicalCount =
    historicalQuery.data?.members.length ??
    (typeof leaderboardQuery.data?.historical_members_total === 'number'
      ? leaderboardQuery.data.historical_members_total
      : null);
  const activeRawMembers = activeBoardQuery.data?.members ?? [];
  const activeFormula = activeBoardQuery.data?.scoring_formula;
  const isPointsBoard = activeBoardQuery.data?.scoring_source === 'proofmesh-points';

  const staleBoard = Boolean(board && activeBoardQuery.error);
  const livePresence = connected && board && !failed && !staleBoard ? snapshot : null;
  const { rows: rankedMembers, fromBoard, fromSnapshot, onlineCount, disagreements, hasRanks } = useMemo(
    () => boardRows(board ? activeRawMembers : [], livePresence),
    [activeRawMembers, board, livePresence],
  );
  const hasOnlinePresence = fromBoard + fromSnapshot > 0;
  const unknownCount = rankedMembers.length - fromBoard - fromSnapshot;
  const [onlineOnly, setOnlineOnly] = useState(false);

  useEffect(() => {
    if (!hasOnlinePresence) setOnlineOnly(false);
  }, [hasOnlinePresence]);

  const onlineFilterActive = onlineOnly && hasOnlinePresence;
  const visibleMembers = useMemo(
    () => (onlineFilterActive ? rankedMembers.filter((row) => row.online === true) : rankedMembers),
    [rankedMembers, onlineFilterActive],
  );

  const memberColumns = useMemo(() => {
    const common: Array<DataColumn<RankedMember>> = [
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
              <span title="在线状态未上报" aria-label={`${row.member}（在线状态未上报）`}>{row.member}</span>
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
    ];
    // Points fills the native handoff, active time and token fields with compatibility zeros.
    if (isPointsBoard) {
      return common.concat([
        {
          key: 'solve',
          header: '求解分',
          align: 'right',
          mono: true,
          sortValue: (row) => row.solve_score ?? -Infinity,
          render: (row) => formatBoardScore(row.solve_score),
        },
        {
          key: 'compute',
          header: '算力分',
          align: 'right',
          mono: true,
          sortValue: (row) => row.compute_score ?? -Infinity,
          render: (row) => formatBoardScore(row.compute_score),
        },
      ]);
    }
    return common.concat([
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
    ]);
  }, [isPointsBoard, memberId]);

  // Rank is a property of this response. A board without ranks instead
  // identifies rows by their original position, independent of score fields.
  const columns = useMemo<Array<DataColumn<RankedMember>>>(() => [
    {
      key: hasRanks ? 'rank' : 'position',
      header: hasRanks ? '名次' : '序号',
      mono: true,
      width: '52px',
      sortValue: (row) => hasRanks ? row.rank ?? Number.MAX_SAFE_INTEGER : row.position,
      render: (row) => formatInteger(hasRanks ? row.rank : row.position),
    },
    ...memberColumns,
  ], [memberColumns, hasRanks]);

  const models = !failed ? snapshot?.leaderboards?.models : undefined;
  const harnesses = !failed ? snapshot?.leaderboards?.harnesses : undefined;
  const modelRows = models ?? board?.models ?? snapshot?.leaderboards?.models;
  const harnessRows = harnesses ?? board?.harnesses ?? snapshot?.leaderboards?.harnesses;
  const sourceLabel = (live: unknown, fallback: unknown) => live ? '集群快照'
    : fallback ? (staleBoard ? '上次贡献榜' : '贡献榜') : '上次集群快照';
  const completions = snapshot?.recent_activity?.recent_completions;
  const verifications = snapshot?.recent_activity?.recent_verifications;

  // Never splice a total and components from two different sampling times.
  const liveTokens = !failed ? snapshot?.tokens : undefined;
  const tokenSource = liveTokens ?? board?.totals ?? snapshot?.tokens;
  const tokens = {
    total: tokenSource?.self_reported_total,
    input: tokenSource?.self_reported_input,
    output: tokenSource?.self_reported_output,
    exploration: tokenSource?.self_reported_exploration,
  };
  const tokenParts = [
    { key: 'input', label: '会话输入', value: tokens.input, tone: 'flesh' },
    { key: 'output', label: '会话输出', value: tokens.output, tone: 'skin' },
    { key: 'exploration', label: '协同探索', value: tokens.exploration, tone: 'pit' },
  ];
  const partialTokens = tokenParts.some(({ value }) => value == null || !Number.isFinite(value) || value < 0);
  const sum = tokenParts.reduce((total, part) => total + (part.value ?? 0), 0);
  const chartTokens = !partialTokens && tokens.total === sum ? tokenParts.filter(({ value }) => value && value > 0) : [];

  return (
    <div className="tab-section">
      {/* 1. Token summary */}
      <section className="card" aria-labelledby="token-summary-heading">
        <div className="section-head">
          <div>
            <h2 id="token-summary-heading">聚合 Token 统计</h2>
            <p className="section-intro">Agent 自报用量，未核验，仅作统计。</p>
          </div>
          {tokenSource && <span className="card-meta">{sourceLabel(liveTokens, board?.totals)}</span>}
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
        {tokenSource && (partialTokens || tokens.total == null || tokens.total !== sum) && (
          <p className="hint">{partialTokens || tokens.total == null ? '仅有部分 Token 数据，缺少总量或分项。' : '分项合计与自报总量不一致。'}暂不显示占比。</p>
        )}
        {chartTokens.length ? (
          <figure className="token-breakdown">
            <div className="token-bar" aria-hidden="true">
              {chartTokens.map((part) => (
                <span key={part.key} data-tone={part.tone} style={{ flexGrow: part.value }} />
              ))}
            </div>
            <figcaption>
              <ul className="legend">
                {chartTokens.map((part) => (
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
                : isPointsBoard
                  ? 'S1 动态积分榜，展示本赛季的求解分和算力分。'
                  : '基于已验证叶子、采纳拆解与协助交接计算的规范成员贡献。在线状态来自集群快照。'}
            </p>
            {board && (
              <div className="monitor-scope">
                <strong>本次返回 {formatInteger(rankedMembers.length)} 位成员</strong>
                <span>{hasRanks ? '名次按 Host 返回值显示，保留并列名次。' : '序号仅表示原始返回顺序，无法据此确定全局名次或同分排名。'}</span>
                {connected && <Link to="/account">查看我的账户</Link>}
              </div>
            )}
            {!unauthorized && (!leaderboardQuery.error || leaderboardQuery.data) ? (
              <ul className="legend leaderboard-legend" aria-label="在线状态图例">
                <li data-status="online">绿色 = 在线</li>
                <li data-status="offline">红色 = 离线</li>
                {hasOnlinePresence ? (
                  <>
                    <li className="leaderboard-legend-count">{staleBoard ? '上次在线' : '当前在线'} {formatInteger(onlineCount)} 人</li>
                    {unknownCount > 0 && <li>状态未知 {formatInteger(unknownCount)} 人</li>}
                    <li>在线来源 · {fromBoard > 0 ? `贡献榜 ${formatInteger(fromBoard)} 人` : ''}{fromSnapshot > 0 ? ` 集群快照 ${formatInteger(fromSnapshot)} 人` : ''}</li>
                    {disagreements > 0 && <li>两处状态不同的 {formatInteger(disagreements)} 人按贡献榜显示。</li>}
                  </>
                ) : !leaderboardLoading ? (
                  <li className="leaderboard-legend-note">实时在线状态暂不可用</li>
                ) : null}
              </ul>
            ) : null}
          </div>
          {board && (board.tasks_merged != null || board.tasks_total != null) ? (
            <span className="card-meta">
              累计合并 {formatInteger(board.tasks_merged)} / {formatInteger(board.tasks_total)} 任务
            </span>
          ) : null}
        </div>

        {!unauthorized && hasDualBoards ? (
          <div ref={scopeTabsRef} className="filter-pills sliding-tabs" role="group" aria-label="排行榜口径">
            <span className="sliding-indicator" aria-hidden="true" />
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
          <MonitorAccess resource="贡献者排行榜" query={activeBoardQuery} />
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
              key={`${authEpoch}:${connected}`}
              rows={visibleMembers}
              columns={columns}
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
                    ? unknownCount ? '未确认有在线成员，部分状态未知' : '当前暂无在线成员'
                    : '未找到符合条件的在线成员'
                  : rankedMembers.length ? '没有匹配的成员'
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
            {board && activeFormula ? (
              <details className="formula-details">
                <summary>查看计分公式</summary>
                <pre className="formula-code">{activeFormula}</pre>
              </details>
            ) : board ? <p className="hint">Host 未返回计分公式。</p> : null}
          </>
        )}
      </section>

      {/* 3. Model & harness totals are independent of the activity feed. */}
      <SnapshotEfficiency modelRows={modelRows} harnessRows={harnessRows}
        modelSource={sourceLabel(models, board?.models)} harnessSource={sourceLabel(harnesses, board?.harnesses)}
        reportMissing={Boolean(snapshot && !leaderboardLoading)} />

      {!snapshot ? (
        failed ? (
          <div className="card empty-state" role="alert">
            <p>集群快照读取失败，近期活动暂不可用。</p>
            <button type="button" className="button button-small" onClick={retry}>重试读取模型与近期活动</button>
          </div>
        ) : <p role="status">正在读取集群快照与近期活动…</p>
      ) : (
        <SnapshotActivity completions={completions} verifications={verifications} />
      )}
    </div>
  );
});
