import { useCallback, useMemo, useState } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { hasAgentsCapability, POLL_INTERVAL_MS } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import type { AgentActivity, AgentsReport } from '@/api/types';
import { formatInteger } from '@/core/format';
import { PersonalTokensSection } from './PersonalTokensSection';
import { WorkList } from './WorkList';
import { useQuery, type QueryResult } from '@/core/hooks';
import { useSession } from '@/core/session';
import { Badge, DataTable, useConfirm, useToast, type DataColumn } from '@/components/ui';
import {
  agentStatusMeta,
  formatTimestamp,
  isFiniteNumber,
  normalizeAgentQuotaSummary,
  verifyingQuotaMeta,
} from './format';

function legacyRef(id: string) {
  return `…${id.slice(-6)}`;
}

function hasAccess(agent: AgentActivity) {
  return agent.access_id != null && String(agent.access_id).trim() !== '';
}

function hasActivity(agent: AgentActivity) {
  return (
    agent.status === 'working' ||
    agent.status === 'idle' ||
    Boolean(agent.node_id) ||
    (agent.solved_hour ?? 0) > 0
  );
}

export interface AgentsSectionProps {
  /** Cache-busting key reflecting current member/session identity. */
  identityKey: string;
  availableRoles?: string[];
  autoFocusSection?: boolean;
  onRevoke?: () => void;
}

export function AgentsSection({ identityKey, availableRoles, autoFocusSection, onRevoke }: AgentsSectionProps) {
  const { client, bootstrap } = useSession();
  const agentsEnabled = hasAgentsCapability(bootstrap);
  const [revision, setRevision] = useState(0);

  const agentsQuery = useQuery<AgentsReport>({
    key: agentsEnabled ? `account-agents:${identityKey}:${revision}` : null,
    enabled: agentsEnabled,
    interval: POLL_INTERVAL_MS,
    clearDataOnUnauthorized: true,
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

  // A last-PAT revoke can release leases. Discard the old snapshot immediately.
  const invalidate = useCallback(() => {
    setRevision((value) => value + 1);
    onRevoke?.();
  }, [onRevoke]);

  return (
    <>
      {availableRoles && (
        <PersonalTokensSection
          key={identityKey}
          identityKey={identityKey}
          availableRoles={availableRoles}
          autoFocusSection={autoFocusSection}
          activity={agentsQuery.error ? null : agentsQuery.data}
          onRevoke={invalidate}
          onRefresh={agentsQuery.refresh}
        />
      )}
      <LeaseSummary key={`leases:${identityKey}`} agentsQuery={agentsQuery} agentsEnabled={agentsEnabled} onRevoke={invalidate} />
    </>
  );
}

function LeaseSummary({ agentsQuery, agentsEnabled, onRevoke }: {
  agentsQuery: QueryResult<AgentsReport>;
  agentsEnabled: boolean;
  onRevoke: () => void;
}) {
  const { client } = useSession();
  const confirm = useConfirm();
  const toast = useToast();
  const report = agentsQuery.error ? null : agentsQuery.data;
  const [revokingAgentId, setRevokingAgentId] = useState<string | null>(null);

  const revokeAgent = useCallback(
    async (agent: AgentActivity) => {
      const ok = await confirm({
        title: '撤销 Agent 访问授权',
        body: `确定撤销 ${legacyRef(agent.agent_id)} 的访问授权吗？当前会话将立即失效，正在进行的任务租约会被释放。`,
        confirmLabel: '确认撤销',
        cancelLabel: '取消',
        tone: 'danger',
      });
      if (!ok) return;
      setRevokingAgentId(agent.agent_id);
      try {
        await commands.revokeAgentAccess(client, {
          agent_id: agent.agent_id,
          access_id: agent.access_id,
        });
        toast.show(`已撤销 ${legacyRef(agent.agent_id)} 的访问授权`, { tone: 'success' });
        onRevoke();
      } catch (error) {
        toast.show(errorMessage(error), { tone: 'error' });
      } finally {
        setRevokingAgentId(null);
      }
    },
    [client, confirm, toast, onRevoke],
  );

  const columns = useMemo<Array<DataColumn<AgentActivity>>>(
    () => [
      {
        key: 'agent_id',
        header: 'Agent',
        mono: true,
        sortValue: (row) => row.agent_id,
        render: (row) => legacyRef(row.agent_id),
      },
      {
        key: 'status',
        header: '状态',
        sortValue: (row) => row.status,
        render: (row) => {
          const meta = agentStatusMeta(row.status);
          return <Badge tone={meta.tone}>{meta.label}</Badge>;
        },
      },
      {
        key: 'node_id',
        header: '当前任务 / 租约',
        mono: true,
        render: (row) => (row.node_id ? legacyRef(row.node_id) : <span className="muted">—</span>),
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
        header: '近一小时解决',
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
          if (!hasAccess(row)) return null;
          const revoking = revokingAgentId === row.agent_id;
          return (
            <button
              type="button"
              className="button button-small button-quiet account-danger-outline"
              disabled={revoking}
              onClick={() => void revokeAgent(row)}
            >
              {revoking ? '撤销中…' : '撤销授权'}
            </button>
          );
        },
      },
    ],
    [revokingAgentId, revokeAgent],
  );

  const [showInactive, setShowInactive] = useState(false);
  const active = report?.agents.filter((agent) => hasActivity(agent) && (!report.work || hasAccess(agent))) ?? [];
  const inactive = report?.agents.filter((agent) => !hasActivity(agent) && hasAccess(agent)) ?? [];
  const agents = showInactive ? [...active, ...inactive] : active;
  const quota = useMemo(() => (report ? normalizeAgentQuotaSummary(report) : null), [report]);

  if (!agentsEnabled) {
    return (
      <section className="card account-section" aria-label="租约与 Agent 活动">
        <div className="account-section-head">
          <div className="account-section-title">
            <h2>租约与 Agent 活动</h2>
            <Badge tone="muted">未启用</Badge>
          </div>
        </div>
        <div className="empty-state" role="status">
          <p className="muted">
            当前 Host 未启用租约与 Agent 活动查询（agents）。
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="card account-section" aria-label="租约与 Agent 活动">
      <div className="account-section-head">
        <div className="account-section-title">
          <h2>租约与 Agent 活动</h2>
        </div>
        <button
          type="button"
          className="button button-small button-quiet"
          onClick={agentsQuery.refresh}
          disabled={agentsQuery.loading}
        >
          {agentsQuery.loading ? '刷新中…' : '刷新活动'}
        </button>
      </div>

      {agentsQuery.error ? (
        <AgentsError error={agentsQuery.error} onRetry={agentsQuery.refresh} />
      ) : !report ? (
        <div className="skeleton-card" aria-busy="true">
          <span className="sr-only">正在读取租约与 Agent 活动…</span>
        </div>
      ) : (
        <>
          <dl className="stats account-agents-stats">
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
          </dl>

          {report.work ? (
            <WorkList work={report.work} />
          ) : quota && quota.verifying.length > 0 ? (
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
                  const nodeLabel = entry.task_id ? `${legacyRef(entry.task_id)} / ${legacyRef(entry.node_id)}` : legacyRef(entry.node_id);
                  return (
                    <li
                      key={`${entry.task_id ?? ''}:${entry.node_id}:${entry.claimed_by ?? ''}:${idx}`}
                      className="account-verifying-row"
                    >
                      <div className="account-verifying-node">
                        <span className="account-verifying-id">{nodeLabel}</span>
                        {entry.claimed_by ? (
                          <span className="account-verifying-agent">{legacyRef(entry.claimed_by)}</span>
                        ) : null}
                      </div>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {report.work && active.length + inactive.length > 0 && <h3>旧版 Agent 授权</h3>}
          {inactive.length > 0 && (
            <label>
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(event) => setShowInactive(event.target.checked)}
              />
              显示仍有授权的离线 Agent（{inactive.length}）
            </label>
          )}
          {agents.length > 0 && (
            <DataTable
              rows={agents}
              columns={columns}
              rowKey={(row) => row.agent_id}
              label="Agent 活动与授权"
              pageSize={10}
              maxHeight="360px"
            />
          )}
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
        <p className="muted">当前账号角色无权查看租约与 Agent 活动。</p>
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
