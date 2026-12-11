/* 集群概览 observatory grid — every table and feed below the KPI tiles.
 *
 * Mirrors the second half of the Engine's renderLive(): completions feed, online
 * provers, member contribution board, verifier pool + module inventory, model and
 * client efficiency boards, verification feed and the shared experience board.
 */

import { useRef } from 'react';
import { DataTable } from '@/components/Pager';
import { ExpandableFeed } from '@/components/FeedList';
import { TrustHint } from '@/components/TrustHint';
import { MarkdownBody } from '@/components/MarkdownPreview';
import { Badge, FeedRow } from '@/components/Tile';
import { StatusId } from '@/components/StatusId';
import { markdownPreviewLine } from '@/core/markdown';
import { formatInteger, formatTimestamp } from '@/core/format';
import type {
  ClusterAlert,
  LiveSnapshot,
  LiveNote,
  WorkerRow,
} from './types';

const NOTE_LABELS: Record<string, string> = {
  planner_broadcast: '规划广播',
  mathlib_tip: 'Mathlib 引理',
  proof_idea: '证明思路',
  blocker: '阻塞',
  question: '提问',
};

function TierBadge({ tier }: { tier?: string }) {
  return <span className="badge tier">{`[${tier || 'U'}]`}</span>;
}

function NotesBoard({ notes, totalCount }: { notes: LiveNote[]; totalCount: number }) {
  const refs = useRef<Array<HTMLDetailsElement | null>>([]);
  refs.current = [];

  const toggleAll = () => {
    const items = refs.current.filter((item): item is HTMLDetailsElement => Boolean(item));
    const allOpen = items.length > 0 && items.every((item) => item.open);
    for (const item of items) item.open = !allOpen;
  };

  if (!notes.length && totalCount) {
    return (
      <section className="wide">
        <div className="row heading">
          <h2>Agent 共享经验板</h2>
        </div>
        <div id="live-notes">{`共 ${totalCount} 条公告`}</div>
      </section>
    );
  }
  if (!notes.length) {
    return (
      <section className="wide">
        <div className="row heading">
          <h2>Agent 共享经验板</h2>
        </div>
        <div id="live-notes">暂无公告</div>
      </section>
    );
  }

  return (
    <section className="wide">
      <div className="row heading">
        <h2>Agent 共享经验板</h2>
        <button type="button" className="lean-cmd" id="toggle-live-notes" onClick={toggleAll}>
          展开全部
        </button>
      </div>
      <div id="live-notes">
        {notes.map((note, index) => {
          const scopeText = [note.task_id, note.node_id, formatTimestamp(note.created_at)]
            .filter(Boolean)
            .join(' · ');
          return (
            <details
              key={String(note.note_id)}
              className="live-note"
              data-key={String(note.note_id)}
              data-kind={note.kind || ''}
              data-authority={note.authority || ''}
              ref={(element) => {
                refs.current[index] = element;
              }}
            >
              <summary className="live-note-summary">
                <div className="live-note-head">
                  <Badge
                    tone={
                      note.kind === 'planner_broadcast'
                        ? 'ok'
                        : note.kind === 'blocker'
                          ? 'bad'
                          : undefined
                    }
                  >
                    {`${note.authority} · ${note.author_role}`}
                  </Badge>
                  <strong className="live-note-kind">{NOTE_LABELS[note.kind] || note.kind}</strong>
                  <span className="live-note-author">{note.author_member}</span>
                  {scopeText ? (
                    <small className="live-note-scope" title={scopeText}>
                      {scopeText}
                    </small>
                  ) : null}
                </div>
                <span className="live-note-preview" title={note.content}>
                  {markdownPreviewLine(note.content)}
                </span>
              </summary>
              <div className="live-note-body">
                <MarkdownBody source={note.content} />
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}

function WorkerModeCell({ worker }: { worker: WorkerRow }) {
  if (worker.trusted) return <>{worker.only_own ? '可信 · 仅本人' : '可信 · 共享'}</>;
  return <TrustHint />;
}

export function Observatory({ snapshot }: { snapshot: LiveSnapshot | null }) {
  const leaderboards = snapshot?.leaderboards;
  const activity = snapshot?.recent_activity;
  const online = snapshot?.online;
  const alerts: ClusterAlert[] = snapshot?.alerts ?? [];
  void alerts;

  const workers: WorkerRow[] = leaderboards?.verifiers ?? [];
  const inventories = workers.filter((worker) => Number.isInteger(worker.module_count));
  const provers = online?.provers.members ?? [];

  const overlaysText = (worker: WorkerRow): string => {
    const preview = worker.cached_overlays || [];
    const remaining = (worker.cached_overlay_count || 0) - preview.length;
    return preview.length
      ? `${preview.join('、')}${remaining > 0 ? ` 等 ${worker.cached_overlay_count} 项` : ''}`
      : '—';
  };

  const efficiencyRows = (
    rows: LiveSnapshot['leaderboards']['models'],
    key: 'model_id' | 'harness',
  ) =>
    rows.map((row) => [
      key === 'model_id' ? (
        <span data-entity={row.model_id || ''}>
          {`${row.model_id || ''} `}
          <TierBadge tier={row.model_tier} />
        </span>
      ) : (
        row.harness || '—'
      ),
      formatInteger(row.verified_leaves),
      formatInteger(row.accepted_decompositions),
      formatInteger(row.research_events),
      formatInteger(row.active_minutes),
      formatInteger(row.research_self_reported_tokens),
      formatInteger(row.self_reported_tokens),
    ]);

  return (
    <>
      <section>
        <details id="completions-details" open>
          <summary>最近成果</summary>
          <ExpandableFeed
            id="completions"
            items={activity?.recent_completions ?? []}
            empty="暂无记录"
            render={(completion, index) => (
              <FeedRow
                key={`${completion.node_id}-${index}`}
                title={`${completion.node_id} · ${({ VERIFIED: '已验证', DECOMPOSED: '已拆分' } as Record<string, string>)[completion.outcome] || completion.outcome}`}
                detail={`${completion.task_id} · ${completion.member_key} · ${completion.model_id} / ${completion.harness} · ${new Date(completion.ended_at * 1000).toLocaleTimeString('zh-CN', { hour12: false })}`}
              />
            )}
          />
        </details>
      </section>

      <section>
        <h2>在线证明成员</h2>
        <p className="section-stat" id="source-live-provers">
          {online
            ? `已认领 ${online.provers.active_leased_nodes} 个节点 · 编译槽使用 ${online.verifiers.busy_slots} / ${online.verifiers.total_slots}`
            : ''}
        </p>
        <DataTable
          id="live-provers"
          nowrap
          columns={[{ label: '成员', entity: true }, { label: '模型', entity: true }, '档位', { label: '租约', align: 'end' }]}
          rows={provers.map((prover) => [
            prover.member,
            prover.model_id || 'unknown',
            <TierBadge key={`${prover.member}-tier`} tier={prover.model_tier} />,
            prover.leased_nodes,
          ])}
        />
        <a id="open-tiers" className="section-link" href="#live/tiers">
          模型分级指南
        </a>
      </section>

      <section className="wide">
        <h2>成员贡献与用量</h2>
        <DataTable
          id="live-members"
          nowrap
          columns={[
            { label: '成员', entity: true },
            { label: '得分', align: 'end' },
            { label: '占比', align: 'end' },
            { label: '叶子', align: 'end' },
            { label: '拆分', align: 'end' },
            { label: '交接', align: 'end' },
            { label: '探索记录', align: 'end' },
            { label: '活跃分钟', align: 'end' },
            { label: '核验次数', align: 'end' },
            { label: '探索 Token', align: 'end' },
            { label: '自报 Token', align: 'end' },
          ]}
          rows={(leaderboards?.members ?? []).map((member) => [
            <StatusId key={`${member.member}-status`} id={member.member} online={Boolean(member.online)} />,
            formatInteger(member.total_score),
            `${member.share_pct}%`,
            formatInteger(member.verified_leaves),
            formatInteger(member.accepted_decompositions),
            formatInteger(member.assisted_handoffs),
            formatInteger(member.research_events),
            formatInteger(member.active_minutes),
            formatInteger(member.verify_calls),
            formatInteger(member.research_self_reported_tokens),
            formatInteger(member.self_reported_tokens),
          ])}
        />
        <details>
          <summary>计分公式</summary>
          <pre id="live-formula">{leaderboards?.scoring_formula ?? ''}</pre>
        </details>
      </section>

      <section className="wide">
        <h2>验证节点</h2>
        <DataTable
          id="live-workers"
          nowrap
          columns={[
            { label: '节点 ID', entity: true },
            { label: '成员', entity: true },
            '后端',
            '版本',
            '模式',
            { label: '忙 / 总槽位', align: 'end' },
            { label: '完成 / 失败', align: 'end' },
            { label: '平均 ms', align: 'end' },
          ]}
          rows={workers.map((worker) => [
            <StatusId
              key={`${worker.worker_id}-status`}
              id={worker.worker_id}
              online={worker.status === 'ONLINE'}
            />,
            worker.member_id || '—',
            worker.backend ?? '—',
            `${worker.worker_version || 'unknown'}${worker.update_available ? ' · 可升级' : ''}`,
            <WorkerModeCell key={`${worker.worker_id}-mode`} worker={worker} />,
            `${worker.active_jobs} / ${worker.max_concurrency}`,
            `${worker.jobs_completed} / ${worker.jobs_failed}`,
            formatInteger(worker.avg_compile_ms),
          ])}
        />
        <details id="worker-module-details" hidden={!inventories.length}>
          <summary>扩展模块</summary>
          <DataTable
            id="worker-modules"
            nowrap
            columns={[{ label: '节点 ID', entity: true }, { label: 'L1 模块数', align: 'end' }, { label: 'L2 模块数', align: 'end' }, '已缓存版本']}
            rows={inventories.map((worker) => [
              <StatusId
                key={`${worker.worker_id}-module-status`}
                id={worker.worker_id}
                online={worker.status === 'ONLINE'}
              />,
              formatInteger(worker.module_count),
              formatInteger(worker.l2_module_count),
              overlaysText(worker),
            ])}
          />
        </details>
      </section>

      <div className="pair">
        <section>
          <h2>模型效率榜</h2>
          <DataTable
            id="live-models"
            nowrap
            columns={[
              { label: '模型', entity: true },
              { label: '已验证叶子', align: 'end' },
              { label: '拆分', align: 'end' },
              { label: '探索记录', align: 'end' },
              { label: '活跃分钟', align: 'end' },
              { label: '探索 Token', align: 'end' },
              { label: '自报 Token', align: 'end' },
            ]}
            rows={efficiencyRows(leaderboards?.models ?? [], 'model_id')}
          />
        </section>
        <section>
          <h2>客户端效率榜</h2>
          <DataTable
            id="live-harnesses"
            nowrap
            columns={[
              { label: '客户端', entity: true },
              { label: '已验证叶子', align: 'end' },
              { label: '拆分', align: 'end' },
              { label: '探索记录', align: 'end' },
              { label: '活跃分钟', align: 'end' },
              { label: '探索 Token', align: 'end' },
              { label: '自报 Token', align: 'end' },
            ]}
            rows={efficiencyRows(leaderboards?.harnesses ?? [], 'harness')}
          />
        </section>
      </div>

      <section>
        <h2>验证记录</h2>
        <p className="section-stat" id="source-live-runs">
          {snapshot
            ? `累计编译 ${snapshot.runtime.total_compile_seconds} 秒 · 排队 ${snapshot.online.verifiers.jobs?.QUEUED ?? 0} 项`
            : ''}
        </p>
        <ExpandableFeed
          id="live-runs"
          items={activity?.recent_verifications ?? []}
          empty="暂无记录"
          render={(run) => (
            <FeedRow
              key={String(run.run_id)}
              title={`${run.node_id} · ${run.ok ? '通过' : '失败'}`}
              detail={`${run.task_id} · ${run.tier} / ${run.backend} · ${run.duration_ms} ms`}
              outcome={run.ok ? 'passed' : 'failed'}
            />
          )}
        />
      </section>

      <NotesBoard
        notes={activity?.recent_notes ?? []}
        totalCount={activity?.recent_notes_count ?? 0}
      />
    </>
  );
}
