import { useCallback, useLayoutEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { hasAgentsCapability, POLL_INTERVAL_MS } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import type { AgentSlot, AgentsReport } from '@/api/types';
import { formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { Badge, DataTable, useConfirm, useToast, type DataColumn } from '@/components/ui';
import {
  agentStatusMeta,
  formatTimestamp,
  isFiniteNumber,
  normalizeAgentQuotaSummary,
  verifyingQuotaMeta,
} from './format';

export interface AgentsSectionProps {
  /** Cache-busting key reflecting current member/session identity. */
  identityKey: string;
}

export function AgentsSection({ identityKey }: AgentsSectionProps) {
  const { client, bootstrap } = useSession();
  const agentsEnabled = hasAgentsCapability(bootstrap);
  const confirm = useConfirm();
  const toast = useToast();
  const countInputId = useId();

  const agentsQuery = useQuery<AgentsReport>({
    key: agentsEnabled ? `account-agents:${identityKey}` : null,
    enabled: agentsEnabled,
    interval: POLL_INTERVAL_MS,
    fetcher: async (signal) => {
      try {
        return await reads.meAgentsActivity(client, signal);
      } catch (error) {
        if (
          error instanceof ApiError &&
          (error.status === 400 || (error.status === 404 && bootstrap.capabilities === undefined))
        ) {
          return await reads.meAgents(client, signal);
        }
        throw error;
      }
    },
  });

  const report = agentsQuery.data;
  const maxInstances = report?.max_instances ?? 0;

  const [desiredDraft, setDesiredDraft] = useState<string>('0');
  const [countError, setCountError] = useState('');
  const [submittingCount, setSubmittingCount] = useState(false);
  const [busySlot, setBusySlot] = useState<number | null>(null);
  const [revokingAgentId, setRevokingAgentId] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (report && isFiniteNumber(report.desired_count)) {
      setDesiredDraft(String(report.desired_count));
      setCountError('');
    }
  }, [report?.desired_count]);

  const parsedDraft = desiredDraft.trim() === '' ? Number.NaN : Number(desiredDraft);
  const draftValid =
    Number.isInteger(parsedDraft) && parsedDraft >= 0 && parsedDraft <= maxInstances;
  const draftChanged = report !== null && draftValid && parsedDraft !== report.desired_count;

  const applyDesiredCount = async (targetCount: number) => {
    setSubmittingCount(true);
    setCountError('');
    try {
      await commands.setAgents(client, { count: targetCount });
      toast.show(
        targetCount === 0
          ? '已停用全部并行 Prover 槽位'
          : `已将期望并行 Prover 数量调整为 ${targetCount}`,
        { tone: 'success' },
      );
      agentsQuery.refresh();
    } catch (error) {
      const msg = errorMessage(error);
      setCountError(msg);
      toast.show(msg, { tone: 'error' });
    } finally {
      setSubmittingCount(false);
    }
  };

  const onCountSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!report) return;
    if (!draftValid) {
      setCountError(`请输入 0 至 ${maxInstances} 之间的整数。`);
      return;
    }
    void applyDesiredCount(parsedDraft);
  };

  const stopAllSlots = async () => {
    const ok = await confirm({
      title: '停用全部并行 Prover 槽位',
      body: `确认将期望并行数设为 0 并停止全部 ${report?.desired_count ?? 0} 个槽位？所有在线 Prover 实例将停止领取新节点，当前活跃租约会按规则释放或结束。`,
      confirmLabel: '确认全部停止',
      cancelLabel: '取消',
      tone: 'danger',
    });
    if (!ok) return;
    await applyDesiredCount(0);
  };

  const stopSlot = useCallback(
    async (slot: AgentSlot) => {
      setBusySlot(slot.slot);
      try {
        await commands.setAgents(client, { stop: [slot.slot] });
        toast.show(`已停止槽位 #${slot.slot}（${slot.agent_id}）`, { tone: 'success' });
        agentsQuery.refresh();
      } catch (error) {
        toast.show(errorMessage(error), { tone: 'error' });
      } finally {
        setBusySlot(null);
      }
    },
    [client, toast, agentsQuery.refresh],
  );

  const revokeAgent = useCallback(
    async (slot: AgentSlot) => {
      const ok = await confirm({
        title: '撤销 Agent 访问授权',
        body: `确定撤销 ${slot.agent_id} 的访问授权吗？当前会话将立即失效，正在进行的任务租约会被释放。`,
        confirmLabel: '确认撤销',
        cancelLabel: '取消',
        tone: 'danger',
      });
      if (!ok) return;
      setRevokingAgentId(slot.agent_id);
      try {
        await commands.revokeAgentAccess(client, {
          agent_id: slot.agent_id,
          access_id: slot.access_id,
        });
        toast.show(`已撤销 ${slot.agent_id} 的访问授权`, { tone: 'success' });
        agentsQuery.refresh();
      } catch (error) {
        toast.show(errorMessage(error), { tone: 'error' });
      } finally {
        setRevokingAgentId(null);
      }
    },
    [client, confirm, toast, agentsQuery.refresh],
  );

  const columns = useMemo<Array<DataColumn<AgentSlot>>>(
    () => [
      {
        key: 'slot',
        header: '槽位',
        mono: true,
        width: '72px',
        sortValue: (row) => row.slot,
        render: (row) => `#${row.slot}`,
      },
      {
        key: 'agent_id',
        header: 'Agent',
        mono: true,
        sortValue: (row) => row.agent_id,
        render: (row) => row.agent_id,
      },
      {
        key: 'status',
        header: '状态',
        sortValue: (row) => row.status,
        render: (row) => {
          const meta = agentStatusMeta(row.status);
          return (
            <span className="account-status-badges">
              <Badge tone={meta.tone}>{meta.label}</Badge>
              <Badge tone={row.enabled ? 'flesh' : 'muted'}>{row.enabled ? '已启用' : '已停用'}</Badge>
            </span>
          );
        },
      },
      {
        key: 'node_id',
        header: '当前任务 / 租约',
        mono: true,
        render: (row) => (row.node_id ? row.node_id : <span className="muted">—</span>),
      },
      {
        key: 'last_seen_at',
        header: '最后心跳',
        hideOnMobile: true,
        sortValue: (row) => row.last_seen_at ?? 0,
        render: (row) => (row.last_seen_at ? formatTimestamp(row.last_seen_at) : '尚未连接'),
      },
      {
        key: 'solved_hour',
        header: '近一小时',
        align: 'right',
        hideOnMobile: true,
        sortValue: (row) => (isFiniteNumber(row.solved_hour) ? row.solved_hour : -1),
        render: (row) => (isFiniteNumber(row.solved_hour) ? formatInteger(row.solved_hour) : '—'),
      },
      {
        key: 'actions',
        header: '操作',
        align: 'right',
        render: (row) => {
          const hasAccess =
            row.access_id !== null && row.access_id !== undefined && String(row.access_id).trim() !== '';
          const stopping = busySlot === row.slot;
          const revoking = revokingAgentId === row.agent_id;
          if (!row.enabled && !hasAccess) return <span className="muted">—</span>;
          return (
            <div className="account-row-actions">
              {row.enabled ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  disabled={stopping || submittingCount}
                  onClick={() => void stopSlot(row)}
                >
                  {stopping ? '停止中…' : '停止槽位'}
                </button>
              ) : null}
              {hasAccess ? (
                <button
                  type="button"
                  className="button button-small button-quiet account-danger-outline"
                  disabled={revoking}
                  onClick={() => void revokeAgent(row)}
                >
                  {revoking ? '撤销中…' : '撤销授权'}
                </button>
              ) : null}
            </div>
          );
        },
      },
    ],
    [busySlot, revokingAgentId, submittingCount, stopSlot, revokeAgent],
  );

  const onlineCount = report
    ? isFiniteNumber(report.online_count)
      ? report.online_count
      : report.agents.filter((agent) => agent.status === 'working' || agent.status === 'idle').length
    : null;

  const solvedHour = report
    ? isFiniteNumber(report.solved_hour)
      ? report.solved_hour
      : report.agents.some((agent) => isFiniteNumber(agent.solved_hour))
        ? report.agents.reduce((sum, agent) => sum + (isFiniteNumber(agent.solved_hour) ? agent.solved_hour : 0), 0)
        : null
    : null;

  const quota = useMemo(() => (report ? normalizeAgentQuotaSummary(report) : null), [report]);

  const stepBy = (delta: number) => {
    const base = Number.isInteger(parsedDraft) ? parsedDraft : (report?.desired_count ?? 0);
    const next = Math.min(maxInstances, Math.max(0, base + delta));
    setDesiredDraft(String(next));
    setCountError('');
  };

  if (!agentsEnabled) {
    return (
      <section className="card account-section" aria-label="我的在线节点与 Agent 管理">
        <div className="account-section-head">
          <div className="account-section-title">
            <h2>我的在线节点</h2>
            <Badge tone="muted">未启用</Badge>
          </div>
        </div>
        <div className="empty-state" role="status">
          <p className="muted">
            当前 Host 未启用在线 Prover 实例管理能力组（agents），暂不可查看或调整并行节点槽位。
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="card account-section" aria-label="我的在线节点与 Agent 管理">
      <div className="account-section-head">
        <div className="account-section-title">
          <h2>我的在线节点</h2>
          {onlineCount !== null ? (
            <Badge tone={onlineCount > 0 ? 'flesh' : 'muted'}>在线 {formatInteger(onlineCount)}</Badge>
          ) : null}
        </div>
        <button
          type="button"
          className="button button-small button-quiet"
          onClick={agentsQuery.refresh}
          disabled={agentsQuery.loading}
        >
          {agentsQuery.loading ? '刷新中…' : '刷新节点'}
        </button>
      </div>

      {agentsQuery.error && !report ? (
        <AgentsError error={agentsQuery.error} onRetry={agentsQuery.refresh} />
      ) : !report ? (
        <div className="skeleton-card" aria-busy="true">
          <span className="sr-only">正在读取在线节点…</span>
        </div>
      ) : (
        <>
          {agentsQuery.error ? (
            <p className="field-error" role="alert">
              刷新节点状态失败：{errorMessage(agentsQuery.error)}
            </p>
          ) : null}

          <dl className="stats account-agents-stats">
            <div className="stat">
              <dt>在线节点</dt>
              <dd>
                <span className="stat-value">{formatInteger(onlineCount)}</span>
              </dd>
            </div>
            <div className="stat">
              <dt>期望并行数</dt>
              <dd>
                <span className="stat-value">
                  {`${formatInteger(report.desired_count)} / ${formatInteger(report.max_instances)}`}
                </span>
              </dd>
            </div>
            {quota?.supportsVerifyingSplit ? (
              <>
                <div className="stat">
                  <dt>解题中</dt>
                  <dd>
                    <span className="stat-value">{formatInteger(quota.solvingCount)}</span>
                  </dd>
                </div>
                <div className="stat">
                  <dt>验证中</dt>
                  <dd>
                    <span className="stat-value">{formatInteger(quota.verifyingCount)}</span>
                  </dd>
                </div>
                <div className="stat">
                  <dt>可用名额</dt>
                  <dd>
                    <span className="stat-value">
                      {`${formatInteger(quota.remainingLeases)} / ${formatInteger(quota.leaseLimit)}`}
                    </span>
                  </dd>
                </div>
              </>
            ) : (
              <>
                <div className="stat">
                  <dt>活跃租约</dt>
                  <dd>
                    <span className="stat-value">
                      {`${formatInteger(quota?.activeLeases)} / ${formatInteger(quota?.leaseLimit)}`}
                    </span>
                  </dd>
                </div>
                <div className="stat">
                  <dt>可用名额</dt>
                  <dd>
                    <span className="stat-value">
                      {`${formatInteger(quota?.remainingLeases)} / ${formatInteger(quota?.leaseLimit)}`}
                    </span>
                  </dd>
                </div>
              </>
            )}
            <div className="stat">
              <dt>近一小时解决</dt>
              <dd>
                <span className="stat-value">{formatInteger(solvedHour)}</span>
              </dd>
            </div>
          </dl>

          {quota && quota.verifying.length > 0 ? (
            <div className="account-verifying" aria-label="验证中节点">
              <div className="account-subhead">
                <h3>验证中节点</h3>
                <span className="account-verifying-summary">
                  {`占名额 ${formatInteger(quota.verifyingOccupiedCount)} · 已归还 ${formatInteger(quota.verifyingReleasedCount)}`}
                </span>
              </div>
              <ul className="account-verifying-list" tabIndex={0} aria-label="验证中节点列表">
                {quota.verifying.map((entry, idx) => {
                  const meta = verifyingQuotaMeta(entry.quota_occupied);
                  const nodeLabel = entry.task_id ? `${entry.task_id} / ${entry.node_id}` : entry.node_id;
                  return (
                    <li
                      key={`${entry.task_id ?? ''}:${entry.node_id}:${entry.claimed_by ?? ''}:${idx}`}
                      className="account-verifying-row"
                    >
                      <div className="account-verifying-node">
                        <span className="account-verifying-id">{nodeLabel}</span>
                        {entry.claimed_by ? (
                          <span className="account-verifying-agent">{entry.claimed_by}</span>
                        ) : null}
                      </div>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          <form className="account-agents-control" onSubmit={onCountSubmit}>
            <div className="account-agents-control-copy">
              <label className="account-agents-control-label" htmlFor={countInputId}>
                并行 Prover 数量
              </label>
              <span className="field-hint">
                {maxInstances > 0
                  ? `最多同时启用 ${formatInteger(maxInstances)} 个槽位；设为 0 将停用全部并行实例。`
                  : '当前成员暂未分配 Prover 并行实例配额。'}
              </span>
              {countError ? (
                <span className="field-error" role="alert">
                  {countError}
                </span>
              ) : null}
            </div>

            <div className="account-agents-control-actions">
              <div className="account-stepper">
                <button
                  type="button"
                  className="account-stepper-btn"
                  aria-label="减少并行数量"
                  disabled={submittingCount || maxInstances === 0 || (Number.isInteger(parsedDraft) && parsedDraft <= 0)}
                  onClick={() => stepBy(-1)}
                >
                  −
                </button>
                <input
                  id={countInputId}
                  className="account-stepper-input"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={maxInstances}
                  step={1}
                  disabled={submittingCount || maxInstances === 0}
                  value={desiredDraft}
                  onChange={(event) => {
                    setDesiredDraft(event.target.value);
                    if (countError) setCountError('');
                  }}
                />
                <button
                  type="button"
                  className="account-stepper-btn"
                  aria-label="增加并行数量"
                  disabled={
                    submittingCount ||
                    maxInstances === 0 ||
                    (Number.isInteger(parsedDraft) && parsedDraft >= maxInstances)
                  }
                  onClick={() => stepBy(1)}
                >
                  +
                </button>
              </div>
              <button
                type="submit"
                className="button button-primary button-small"
                disabled={submittingCount || maxInstances === 0 || !draftChanged}
              >
                {submittingCount ? '应用中…' : '应用并行数'}
              </button>
              {report.desired_count > 0 ? (
                <button
                  type="button"
                  className="button button-small button-danger"
                  disabled={submittingCount}
                  onClick={() => void stopAllSlots()}
                >
                  全部停止
                </button>
              ) : null}
            </div>
          </form>

          <DataTable
            rows={report.agents}
            columns={columns}
            rowKey={(row) => `${row.slot}:${row.agent_id}`}
            label="在线 Prover 节点列表"
            pageSize={10}
            maxHeight="360px"
            empty="暂无 Prover 节点槽位，可先调整上方并行数量或连接客户端。"
          />
        </>
      )}
    </section>
  );
}

function AgentsError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  if (error instanceof ApiError && error.status === 401) {
    return (
      <div className="empty-state" role="alert">
        <p className="muted">当前凭据无效或已过期，请重新连接成员令牌或重新登录。</p>
      </div>
    );
  }
  if (error instanceof ApiError && error.status === 403) {
    return (
      <div className="empty-state">
        <p className="muted">当前账号角色无权查看或管理 Prover 并行节点。</p>
      </div>
    );
  }
  return (
    <div className="empty-state" role="alert">
      <p>暂时无法读取节点状态：{errorMessage(error)}</p>
      <button type="button" className="button button-small" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}
