/* 集群概览 — live board, Metro tiles, task progress, model tier guide.
 *
 * Ported from the Engine's renderLive / renderTilePeeks / renderHostStatus.
 * The observatory grid below the tiles lives in ./Observatory.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi, useSession } from '@/core/session';
import { POLL_INTERVAL_MS } from '@/api/config';
import { reads } from '@/api/endpoints';
import { errorMessage } from '@/api/client';
import { useQuery, useTick } from '@/core/hooks';
import { formatClock, formatCompactTokens, formatInteger } from '@/core/format';
import { pieBackground } from '@/components/MetricPie';
import { TokenSummary } from './TokenSummary';
import { focusSection } from '@/core/router';
import { playStartEntrance } from '@/core/theme';
import { useUI } from '@/core/ui';
import { Tile, MergedTileIcon } from '@/components/Tile';
import { TileMotionSwitch } from '@/components/TileMotionSwitch';
import { TaskProgress } from './TaskProgress';
import { TierGuide } from './TierGuide';
import { Observatory } from './Observatory';
import type { ClusterAlert, LiveSnapshot } from './types';

type SyncPoint = { epoch: number; mono: number; started: number };

function alertClass(severity: string): string {
  return severity || 'warning';
}

export function LiveView({ sub }: { sub: string }) {
  const api = useApi();
  const { connected, canOpenWorkbench, authEpoch } = useSession();
  const { setStatus } = useUI();
  /* 点击“查看待重规划任务”时递增，TaskProgress 收到后自动勾选筛选。 */
  const [needsReplanSignal, setNeedsReplanSignal] = useState(0);

  const { data: live, error } = useQuery<LiveSnapshot>({
    key: `cluster-live:${connected ? 'auth' : 'public'}:${authEpoch}`,
    interval: POLL_INTERVAL_MS,
    fetcher: async (signal) => {
      const payload = await reads.clusterLive(api, !connected);
      return payload as unknown as LiveSnapshot;
    },
  });

  const sync = useRef<SyncPoint | null>(null);
  const tick = useTick(1000);
  const nowSeconds = useMemo(() => {
    void tick;
    const point = sync.current;
    return point ? point.epoch + (performance.now() - point.mono) / 1000 : Date.now() / 1000;
  }, [tick, live]);

  useEffect(() => {
    const runtime = live?.runtime;
    if (!runtime) return;
    const mono = performance.now();
    const previous = sync.current;
    if (!previous || runtime.server_time > previous.epoch || runtime.host_started_at !== previous.started) {
      sync.current = { epoch: runtime.server_time, mono, started: runtime.host_started_at };
    }
  }, [live]);

  useEffect(() => {
    if (error && !live) setStatus(errorMessage(error));
  }, [error, live, setStatus]);

  const boardRef = useRef<HTMLDivElement>(null);
  const shown = useRef(false);
  const tierGuide = sub === 'tiers';

  useEffect(() => {
    if (tierGuide || !boardRef.current) return;
    if (!shown.current) {
      shown.current = true;
      playStartEntrance(boardRef.current);
    }
  }, [tierGuide]);

  /* The hero uses viewport variables; keep them in sync, like sizeOverview().
   * On a coarse pointer (phones) freeze --overview-viewport: iOS Edge resizes the
   * WKWebView while the toolbar collapses, so recomputing it on every height-only
   * resize makes the board breathe. Recompute only on mount, width or orientation
   * changes; a fine pointer still follows every window resize. */
  useEffect(() => {
    const hero = document.querySelector<HTMLElement>('.overview-hero');
    if (!hero) return;
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    let lastWidth = window.innerWidth;
    let lastOrientation = window.matchMedia('(orientation: portrait)').matches ? 'portrait' : 'landscape';

    const applyTop = () => {
      const top = hero.getBoundingClientRect().top + window.scrollY;
      hero.style.setProperty('--overview-top', `${top}px`);
    };
    const applyViewport = (force = false) => {
      const width = window.innerWidth;
      const orientation = window.matchMedia('(orientation: portrait)').matches
        ? 'portrait'
        : 'landscape';
      if (!force && coarse && width === lastWidth && orientation === lastOrientation) return;
      hero.style.setProperty('--overview-viewport', `${Math.round(window.innerHeight)}px`);
      lastWidth = width;
      lastOrientation = orientation;
    };
    const onResize = () => {
      applyTop();
      applyViewport();
    };

    applyTop();
    applyViewport(true);
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    /* Header height changes move the hero; they must not unfreeze the viewport. */
    const observer = new ResizeObserver(applyTop);
    for (const part of document.querySelectorAll('.masthead,.destinations,#site-notices,#update-banner,#message')) {
      observer.observe(part);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      observer.disconnect();
    };
  }, []);

  /* Deep links such as #live/live-members scroll to their section. */
  useEffect(() => {
    if (!sub || tierGuide || !['live-provers', 'completions', 'live-runs', 'live-members', 'task-progress'].includes(sub)) {
      return;
    }
    const target = document.getElementById(sub);
    const section = target?.closest('section');
    if (section) focusSection(section as HTMLElement);
  }, [sub, tierGuide]);

  const online = live?.online;
  const runtime = live?.runtime;
  const outcomes = live?.outcomes;
  const tokens = live?.tokens;
  const leaderboards = live?.leaderboards;
  const activity = live?.recent_activity;
  const tasks = live?.tasks_summary ?? [];
  const alerts: ClusterAlert[] = live?.alerts ?? [];
  const uptime = runtime ? Math.max(0, nowSeconds - runtime.host_started_at) : 0;

  const roleCounts = online?.role_counts;
  const onlineMembers = useMemo(() => {
    if (!online || !leaderboards) return [];
    const names = [
      ...online.planners.members.map((p) => p.member),
      ...online.provers.members.map((p) => p.member),
      ...leaderboards.verifiers.filter((w) => w.status === 'ONLINE').map((w) => w.worker_id),
    ];
    return [...new Set(names)].slice(0, 3);
  }, [online, leaderboards]);

  const proverPeek = useMemo(() => {
    const prover =
      online?.provers.members.find((p) => p.leased_nodes) || online?.provers.members[0];
    return prover ? [prover.member, `已领 ${prover.leased_nodes} 项 · ${prover.model_id}`] : null;
  }, [online]);

  const completion = activity?.recent_completions?.[0];
  const completionPeek = completion
    ? [completion.node_id, `${completion.member_key} · ${completion.outcome === 'DECOMPOSED' ? '已拆分' : '已验证'}`]
    : null;
  const run = activity?.recent_verifications?.[0];
  const runPeek = run ? [run.node_id, `${run.ok ? '通过' : '失败'} · ${run.tier} · ${run.duration_ms} ms`] : null;
  const topContributor = useMemo(() => {
    const members = leaderboards?.members ?? [];
    return members.reduce<typeof members[number] | null>(
      (top, member) => (member.self_reported_tokens > (top?.self_reported_tokens || 0) ? member : top),
      null,
    );
  }, [leaderboards]);
  const contributorPeek = topContributor
    ? [topContributor.member, `${formatCompactTokens(topContributor.self_reported_tokens)} Token`]
    : null;
  const mergedTask = tasks.find((task) =>
    ['MERGED', 'PREFLIGHT_PASSED', 'PREFLIGHT_FAILED'].includes(task.status),
  );
  const mergedPeek = mergedTask
    ? [mergedTask.module_name.split('.').pop() || mergedTask.module_name, `${mergedTask.verified_leaves} / ${mergedTask.total_leaves} 叶节点已验证`]
    : null;
  const openTask = tasks.find((task) => task.open_nodes > 0);
  const openPeek = openTask
    ? [openTask.module_name.split('.').pop() || openTask.module_name, `${openTask.open_nodes} 个节点待认领`]
    : null;

  const verifierMode = online?.verifiers?.verifier_mode ?? online?.verifiers?.mode;
  const modeLabel = verifierMode === 'remote' ? '远程验证' : verifierMode === 'local' ? '本地验证' : '';
  const backendLabel = runtime?.backend === 'mock' ? '模拟后端' : runtime?.backend || '';

  return (
    <div id="live">
      <div id="live-board" ref={boardRef} hidden={tierGuide}>
        <div className="overview-hero">
          <div className="view-title">
            <h1>集群概览</h1>
            <div className="host-status">
              <span id="host-clock">{live ? '主机在线' : '等待连接'}</span>
              <span id="host-mode">
                {live ? [modeLabel, backendLabel].filter(Boolean).join(' · ') : ''}
              </span>
              <small id="as-of">
                {live
                  ? `更新于 ${new Date(nowSeconds * 1000).toLocaleTimeString('zh-CN', { hour12: false })}`
                  : ''}
              </small>
              <TileMotionSwitch
                id="tile-motion"
                label="动态磁贴"
                scopeRef={boardRef}
                trackSelector="#kpis .tile-track"
              />
            </div>
          </div>
          <div id="alerts" aria-live="polite" hidden={!alerts.length}>
            {alerts.map((alert, index) => (
              <p
                key={`${alert.code}-${index}`}
                className={`${alertClass(alert.severity)}${alert.code === 'NEEDS_REPLAN' ? ' alert-action' : ''}`}
              >
                {alert.message}
                {alert.code === 'NEEDS_REPLAN' ? (
                  <>
                    {' '}
                    <button
                      type="button"
                      onClick={() => {
                        setNeedsReplanSignal((value) => value + 1);
                        focusSection(document.getElementById('task-progress'));
                      }}
                    >
                      查看待重规划任务
                    </button>
                  </>
                ) : null}
              </p>
            ))}
          </div>

          <div className="kpis" id="kpis">
            <Tile
              href="#live/live-provers"
              title="在线节点"
              peekId="peek-live-provers"
              footer="查看在线成员"
              peek={
                proverPeek ? (
                  <>
                    <b>{proverPeek[0]}</b>
                    <small>{proverPeek[1]}</small>
                  </>
                ) : null
              }
            >
              <div className="node-summary">
                <div>
                  <strong id="value-live-provers">{online ? formatInteger(online.total_nodes) : '—'}</strong>
                  <div className="chart-legend node-legend" lang="en">
                    <small>
                      Planner <span id="planner-count">{roleCounts ? roleCounts.planner : '—'}</span>
                    </small>
                    <small>
                      Prover <span id="prover-count">{roleCounts ? roleCounts.prover : '—'}</span>
                    </small>
                    <small>
                      Verifier <span id="worker-count">{roleCounts ? roleCounts.verifier : '—'}</span>
                    </small>
                    <small title="按持有有效探索工单的成员去重">
                      Researcher <span id="researcher-count">{roleCounts ? roleCounts.researcher : '—'}</span>
                    </small>
                  </div>
                </div>
                <span
                  id="node-pie"
                  className="metric-pie"
                  aria-hidden="true"
                  style={{ backgroundImage: roleCounts ? pieBackground([roleCounts.planner, roleCounts.prover, roleCounts.verifier, roleCounts.researcher]) : 'none' }}
                />
              </div>
              <div className="tile-field">
                <small>部分在线列表</small>
                <div id="online-sample" className="member-sample">
                  {onlineMembers.length
                    ? onlineMembers.map((name) => <span key={name}>{name}</span>)
                    : online?.total_nodes
                      ? '暂无可展示成员'
                      : '暂无在线节点'}
                </div>
              </div>
            </Tile>

            <Tile
              href="#live/completions"
              title="运行时长"
              peekId="peek-completions"
              footer="最近成果"
              peek={
                completionPeek ? (
                  <>
                    <b>{completionPeek[0]}</b>
                    <small>{completionPeek[1]}</small>
                  </>
                ) : null
              }
            >
              <strong id="live-clock">{live ? formatClock(uptime) : '—'}</strong>
              <div className="tile-field">
                <small>最近一条结果</small>
                <span id="detail-completions">
                  {completion
                    ? `${completion.outcome === 'DECOMPOSED' ? '已拆分' : '已验证'} · ${completion.node_id}`
                    : '暂无成果'}
                </span>
              </div>
            </Tile>

            <Tile
              href="#live/live-runs"
              title="验证通过率"
              peekId="peek-live-runs"
              footer="更多记录"
              peek={
                runPeek ? (
                  <>
                    <b>{runPeek[0]}</b>
                    <small>{runPeek[1]}</small>
                  </>
                ) : null
              }
            >
              <strong id="value-live-runs">
                {runtime?.verify_runs_total ? `${runtime.verify_pass_rate_pct}%` : '—'}
              </strong>
              <small id="detail-live-runs">
                {runtime ? `${runtime.verify_runs_passed} / ${runtime.verify_runs_total} 次通过` : '—'}
              </small>
            </Tile>

            <Tile
              href="#live/live-members"
              title="自报 Token 用量"
              peekId="peek-live-members"
              footer="详细用量"
              peek={
                contributorPeek ? (
                  <>
                    <b>{contributorPeek[0]}</b>
                    <small>{contributorPeek[1]}</small>
                  </>
                ) : null
              }
            >
              <TokenSummary tokens={tokens} />
            </Tile>

            <Tile
              href="#live/task-progress"
              title="已合并任务"
              peekId="peek-task-progress"
              footer="任务详情"
              art={<MergedTileIcon />}
              peek={
                mergedPeek ? (
                  <>
                    <b>{mergedPeek[0]}</b>
                    <small>{mergedPeek[1]}</small>
                  </>
                ) : null
              }
            >
              <strong id="value-task-progress">{outcomes ? formatInteger(outcomes.tasks_merged) : '—'}</strong>
              <progress
                id="merged-progress"
                aria-label="已合并任务进度"
                max={outcomes?.tasks_total || 1}
                value={outcomes?.tasks_merged ?? 0}
              />
              <small id="detail-task-progress">
                {outcomes ? `共 ${outcomes.tasks_total} 个任务` : '—'}
              </small>
            </Tile>

            <Tile
              href={openTask ? `#workbench/${encodeURIComponent(openTask.task_id)}` : '#workbench'}
              id="open-task-link"
              title="待认领节点"
              peekId="peek-workbench"
              footer="任务工作台"
              peek={
                openPeek ? (
                  <>
                    <b>{openPeek[0]}</b>
                    <small>{openPeek[1]}</small>
                  </>
                ) : null
              }
            >
              <strong id="value-workbench">{outcomes ? formatInteger(outcomes.open_nodes) : '—'}</strong>
              <div className="tile-field">
                <small>任务 ID</small>
                <span id="detail-workbench">{openTask?.task_id || '暂无可认领任务'}</span>
              </div>
            </Tile>
          </div>
        </div>

        <div className="observatory-grid">
          <TaskProgress
            tasks={tasks}
            canOpenWorkbench={canOpenWorkbench}
            needsReplanSignal={needsReplanSignal}
            sourceTaskProgress={
              outcomes
                ? `已验证 ${outcomes.verified_leaves} 个叶节点 · 已采纳 ${outcomes.accepted_decompositions} 次拆分 · 验证代码 ${outcomes.verified_lines} 行`
                : ''
            }
            sourceHandoffs={
              outcomes
                ? `协助交接 ${outcomes.assisted_handoffs} 次 · 有效重规划 ${outcomes.useful_replan_triggers} 次`
                : ''
            }
          />
          <Observatory snapshot={live} />
        </div>
      </div>

      <TierGuide open={tierGuide} summary={live?.model_tiers_summary} />
    </div>
  );
}
