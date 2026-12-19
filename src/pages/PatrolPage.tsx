/* Result patrol page (`/patrol`, issue #642 slice 3).
 *
 * Cross-task review queue over the patrol candidates: importance-ordered
 * list, digest overview, human review conclusions and a manual patrol run.
 * The queue is readable by any authenticated role; review and run controls
 * are planner/admin (the Host enforces the same gate server-side).
 *
 * Degradation: the patrol route group is opt-in on the Host. When it is not
 * enabled the endpoints answer 404 (Python fallback) or 503 (unwired); the
 * page shows an empty state instead of an error storm.
 */

import { useEffect, useState } from 'react';
import { errorMessage } from '@/api/client';
import { reads, commands } from '@/api/endpoints';
import type { PatrolCandidate, PatrolDigest } from '@/api/types';
import { Badge, useToast } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { Link } from 'react-router-dom';
import { githubBindingState, useSession } from '@/core/session';
import { ReviewModal } from '@/features/patrol/ReviewModal';
import {
  PATROL_REVIEW_META,
  PATROL_STATUS_META,
  formatPatrolTime,
  isPatrolUnavailable,
  patrolReviewInfo,
  patrolStatusInfo,
} from '@/features/patrol/patrol-meta';
import { isVerifierOnlyRoles } from '@/features/workbench/utils';
import '@/styles/patrol.css';

const DIGEST_ORDER = [
  'pending',
  'reviewed',
  'literature_covered',
  'needs_recheck',
  'hold_publication',
] as const;

// The route unmounts when the user leaves /patrol. Keep the last successful
// payload so returning from a top-nav destination paints real rows immediately
// while the query revalidates, instead of showing a false empty state.
const patrolCandidateCache = new Map<string, PatrolCandidate[]>();
const patrolDigestCache = new Map<string, PatrolDigest>();

export function clearPatrolCache() {
  patrolCandidateCache.clear();
  patrolDigestCache.clear();
}

export function PatrolPage() {
  const session = useSession();
  const toast = useToast();
  const [reviewFilter, setReviewFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [reviewTarget, setReviewTarget] = useState<PatrolCandidate | null>(null);
  const [running, setRunning] = useState(false);
  // #99 review round 2: the Host answers 403 to verifier-only credentials on
  // the patrol reads (same boundary as the task queue), so those callers must
  // not fire the queries at all — they get a role notice instead of an error.
  // bootstrapReady holds the gate until /api/health has resolved the roles,
  // so no request fires in the gap before verifier-only roles are known.
  const canRead =
    session.bootstrapReady && session.connected && !isVerifierOnlyRoles(session.roles);

  useEffect(() => {
    document.title = '成果巡检 · ProofMesh';
  }, []);

  const candidatesKey = canRead
    ? `patrol-candidates:${session.authEpoch}:${reviewFilter}:${statusFilter}`
    : null;
  const digestKey = canRead ? `patrol-digest:${session.authEpoch}` : null;

  const candidatesQuery = useQuery<PatrolCandidate[]>({
    key: candidatesKey,
    enabled: canRead,
    initialData: candidatesKey ? patrolCandidateCache.get(candidatesKey) ?? null : null,
    fetcher: (signal) =>
      reads.patrolCandidates(
        session.client,
        {
          review_state: reviewFilter || undefined,
          status_class: statusFilter || undefined,
        },
        signal,
      ),
  });

  const digestQuery = useQuery<PatrolDigest>({
    key: digestKey,
    enabled: canRead,
    initialData: digestKey ? patrolDigestCache.get(digestKey) ?? null : null,
    fetcher: (signal) => reads.patrolDigest(session.client, signal),
  });

  useEffect(() => {
    if (candidatesKey && candidatesQuery.data !== null) {
      patrolCandidateCache.set(candidatesKey, candidatesQuery.data);
    }
  }, [candidatesKey, candidatesQuery.data]);

  useEffect(() => {
    if (digestKey && digestQuery.data) {
      patrolDigestCache.set(digestKey, digestQuery.data);
    }
  }, [digestKey, digestQuery.data]);

  const unavailable = isPatrolUnavailable(candidatesQuery.error);
  const candidates = candidatesQuery.data ?? [];
  const digest = digestQuery.data;
  const candidatesPending = candidatesQuery.data === null && !candidatesQuery.error;

  const refresh = () => {
    candidatesQuery.refresh();
    digestQuery.refresh();
  };

  const runPatrol = async () => {
    // #99 review round 2: re-entry guard before React re-renders the disabled
    // button, so a fast double click cannot stack two runs.
    if (running) return;
    setRunning(true);
    try {
      const report = await commands.patrolRun(session.client);
      toast.show(
        `巡检完成：共 ${report.total} 条候选，新增 ${report.new_candidates.length}，` +
          `重见 ${report.reappeared}，状态升级 ${report.status_upgrades.length}`,
        { tone: 'success' },
      );
      refresh();
    } catch (caught) {
      toast.show(errorMessage(caught), { tone: 'error' });
    } finally {
      setRunning(false);
    }
  };

  // The patrol surface is authenticated-only (#99 review): anonymous
  // visitors get a sign-in prompt instead of a request that 401s and a
  // simultaneously rendered error and empty state.
  if (!session.bootstrapReady) {
    return <p role="status">正在确认成员身份…</p>;
  }
  if (!session.connected) {
    const unbound = githubBindingState(session.bootstrap) === 'unbound';
    return (
      <div className="patrol">
        <div className="page-head">
          <h1>成果巡检</h1>
        </div>
        <div className="card patrol-empty" role="status">
          <h2>{unbound ? '待绑定成员身份' : '需要登录'}</h2>
          {unbound ? (
            <p>已登录 GitHub。请到<Link to="/account">个人中心</Link>完成成员绑定后查看巡检队列。</p>
          ) : (
            <p>成果巡检队列仅对已认证成员开放。请先登录后再回到本页。</p>
          )}
        </div>
      </div>
    );
  }

  // #99 review round 2: verifier-only credentials are refused server-side
  // (403), so show a clean role-boundary notice instead of an error storm.
  if (isVerifierOnlyRoles(session.roles)) {
    return (
      <div className="patrol">
        <div className="page-head">
          <h1>成果巡检</h1>
        </div>
        <div className="card patrol-empty" role="status">
          <h2>角色不可用</h2>
          <p>成果巡检队列不对验证者专属凭据开放（与任务读取同界）。如需查阅，请换用具备其他角色的成员凭据。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="patrol">
      <div className="page-head">
        <h1>成果巡检</h1>
        {/* #99 review round 2: no run button while the route group is off. */}
        {session.isPlanner && !unavailable ? (
          <button
            type="button"
            className="button button-small button-primary"
            onClick={() => void runPatrol()}
            disabled={running}
          >
            {running ? '巡检中…' : '立即巡检'}
          </button>
        ) : null}
      </div>

      {unavailable ? (
        <div className="card patrol-empty" role="status">
          <h2>巡检路由未启用</h2>
          <p>
            当前 Host 未启用成果巡检路由组。在 Host 配置的路由列表中启用
            <code> patrol</code> 后重新加载本页面。
          </p>
        </div>
      ) : (
        <>
          {digest ? (
            <PatrolDigestPanel digest={digest} />
          ) : candidatesPending ? (
            <div className="card skeleton-card patrol-loading-digest" aria-hidden="true" />
          ) : null}

          <div className="patrol-filters">
            <label className="field">
              <span className="field-label">审阅状态</span>
              <select
                className="select"
                value={reviewFilter}
                onChange={(event) => setReviewFilter(event.target.value)}
              >
                <option value="">全部</option>
                {DIGEST_ORDER.map((state) => (
                  <option key={state} value={state}>
                    {PATROL_REVIEW_META[state].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">状态类别</span>
              <select
                className="select"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <option value="">全部</option>
                {Object.keys(PATROL_STATUS_META).map((status) => (
                  <option key={status} value={status}>
                    {PATROL_STATUS_META[status as keyof typeof PATROL_STATUS_META].label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {candidatesQuery.error && !unavailable ? (
            <p className="notice" role="alert">
              队列加载失败：{errorMessage(candidatesQuery.error)}
            </p>
          ) : null}

          {candidatesPending ? (
            <div className="patrol-loading" role="status" aria-busy="true">
              <span className="sr-only">正在读取巡检队列…</span>
              {[0, 1, 2].map((index) => (
                <div key={index} className="card skeleton-card patrol-loading-row" aria-hidden="true" />
              ))}
            </div>
          ) : candidates.length === 0 &&
            !candidatesQuery.loading &&
            !candidatesQuery.error &&
            !unavailable ? (
            <div className="card patrol-empty" role="status">
              <p>暂无巡检候选。运行一次巡检或稍后再来。</p>
            </div>
          ) : (
            <ul className="patrol-list">
              {candidates.map((candidate) => (
                <PatrolRow
                  key={`${candidate.task_id}:${candidate.node_id}`}
                  candidate={candidate}
                  canReview={session.isPlanner}
                  onReview={() => setReviewTarget(candidate)}
                />
              ))}
            </ul>
          )}
        </>
      )}

      {reviewTarget ? (
        <ReviewModal
          candidate={reviewTarget}
          onClose={() => setReviewTarget(null)}
          onDone={refresh}
        />
      ) : null}
    </div>
  );
}

function PatrolDigestPanel({ digest }: { digest: PatrolDigest }) {
  return (
    <section className="card patrol-digest" aria-label="待复核摘要">
      <h2>待复核摘要</h2>
      <ul className="patrol-counts">
        {DIGEST_ORDER.map((state) => (
          <li key={state}>
            <Badge tone={PATROL_REVIEW_META[state].tone}>{PATROL_REVIEW_META[state].label}</Badge>
            <span className="patrol-count">{digest.counts[state] ?? 0}</span>
          </li>
        ))}
      </ul>
      <p className="field-hint">
        新增高影响提醒 {digest.alerts.length} 条；状态升级 {digest.upgrades.length} 条。
        已记录结论的候选不会重复提醒。
      </p>
      {digest.upgrades.length > 0 ? (
        <ul className="patrol-upgrades">
          {digest.upgrades.map((upgrade) => (
            <li key={`${upgrade.task_id}:${upgrade.node_id}:${upgrade.at}`}>
              <code>{upgrade.task_id}{upgrade.node_id ? ` / ${upgrade.node_id}` : ''}</code>
              {' '}
              {patrolStatusInfo(upgrade.from).label} → {patrolStatusInfo(upgrade.to).label}
              <span className="patrol-meta-time">{formatPatrolTime(upgrade.at)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function PatrolRow({
  candidate,
  canReview,
  onReview,
}: {
  candidate: PatrolCandidate;
  canReview: boolean;
  onReview: () => void;
}) {
  const status = patrolStatusInfo(candidate.status_class);
  const review = patrolReviewInfo(candidate.review_state);
  return (
    <li className="card patrol-row">
      <div className="patrol-row-head">
        <Badge tone={status.tone} title={`状态类别：${candidate.status_class}`}>
          {status.label}
        </Badge>
        <Badge tone={review.tone} title={`审阅状态：${candidate.review_state}`}>
          {review.label}
        </Badge>
        <code className="patrol-ids">
          {candidate.task_id}
          {candidate.node_id ? ` / ${candidate.node_id}` : ''}
        </code>
        <span className="patrol-seen" title="巡检重见次数">
          ×{candidate.seen_count}
        </span>
      </div>
      <p className="patrol-statement">{candidate.statement}</p>
      <div className="patrol-row-meta">
        <span>首见 {formatPatrolTime(candidate.first_seen_at)}</span>
        <span>最近 {formatPatrolTime(candidate.last_seen_at)}</span>
        {candidate.depends_on.length > 0 ? <span>依赖 {candidate.depends_on.length} 项</span> : null}
        {canReview ? (
          <button type="button" className="button button-small button-quiet" onClick={onReview}>
            记录审阅
          </button>
        ) : null}
      </div>
      {candidate.review_note ? <p className="patrol-note">备注：{candidate.review_note}</p> : null}
    </li>
  );
}
