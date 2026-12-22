/* Sub-tab 6: Verification runs & contribution credits via shared DataTable. */

import { useMemo } from 'react';
import { hasVerifierPool } from '@/api/config';
import { ApiError, errorMessage } from '@/api/client';
import { reads } from '@/api/endpoints';
import type {
  CreditMember,
  TaskContributor,
  TaskCredits,
  TaskDetail,
  TaskVerifications,
  VerificationRow,
} from '@/api/types';
import { CopyButton } from '@/components/CopyButton';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { formatClock, formatInteger, formatMillis, formatPercent } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { unwrapVerifications } from './utils';

const contributorColumns: DataColumn<TaskContributor>[] = [
  {
    key: 'contributor',
    header: '贡献者',
    sortValue: (row) => row.contributor,
    render: (row) => row.contributor,
  },
  {
    key: 'model_id',
    header: '模型',
    sortValue: (row) => row.model_id,
    render: (row) => row.model_id,
  },
  {
    key: 'harness',
    header: 'Harness',
    sortValue: (row) => row.harness,
    render: (row) => [row.harness, row.harness_version].filter(Boolean).join(' '),
  },
  {
    key: 'verified_leaves',
    header: '已验叶子',
    align: 'right',
    sortValue: (row) => row.verified_leaves,
    render: (row) => formatInteger(row.verified_leaves),
  },
  {
    key: 'decompositions',
    header: '拆解次数',
    align: 'right',
    sortValue: (row) => row.decompositions,
    render: (row) => formatInteger(row.decompositions),
  },
];

export interface VerificationsCreditsTabProps {
  task: TaskDetail;
  onJumpNode: (nodeId: string) => void;
}

export function VerificationsCreditsTab({ task, onJumpNode }: VerificationsCreditsTabProps) {
  const { client, authEpoch, bootstrap } = useSession();
  const showHistory = hasVerifierPool(bootstrap);

  const verificationsQuery = useQuery<TaskVerifications | VerificationRow[]>({
    key: showHistory ? `wb-verifications:${task.task_id}:${authEpoch}` : null,
    fetcher: (signal) => reads.taskVerifications(client, task.task_id, signal),
  });

  const creditsQuery = useQuery<TaskCredits>({
    key: `wb-credits:${task.task_id}:${authEpoch}`,
    fetcher: (signal) => reads.taskCredits(client, task.task_id, signal),
  });

  const runs = useMemo(
    () => unwrapVerifications(verificationsQuery.data),
    [verificationsQuery.data],
  );
  const members = creditsQuery.data?.members ?? [];
  const contributors = creditsQuery.data?.contributors;
  const title = creditsQuery.data?.members && !contributors ? '任务贡献分明细' : '任务贡献明细';

  const runColumns = useMemo<Array<DataColumn<VerificationRow>>>(
    () => [
      {
        key: 'run_id',
        header: '运行 ID',
        mono: true,
        sortValue: (row) => (typeof row.run_id === 'number' ? row.run_id : String(row.run_id ?? '')),
        render: (row) => (row.run_id != null ? `#${row.run_id}` : '—'),
      },
      {
        key: 'node_id',
        header: '节点',
        mono: true,
        sortValue: (row) => row.node_id ?? '',
        render: (row) =>
          row.node_id ? (
            <button type="button" className="text-button wb-mono" onClick={() => onJumpNode(row.node_id)}>
              {row.node_id}
            </button>
          ) : (
            '—'
          ),
      },
      {
        key: 'ok',
        header: '结果',
        sortValue: (row) => (row.ok ? 1 : 0),
        render: (row) => <Badge tone={row.ok ? 'skin' : 'pit'}>{row.ok ? '通过' : '失败'}</Badge>,
      },
      {
        key: 'tier',
        header: '档位',
        mono: true,
        sortValue: (row) => row.tier ?? '',
        render: (row) => row.tier || '—',
      },
      {
        key: 'backend',
        header: '后端',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.backend ?? '',
        render: (row) => row.backend || '—',
      },
      {
        key: 'duration_ms',
        header: '耗时',
        align: 'right',
        mono: true,
        sortValue: (row) => row.duration_ms ?? 0,
        render: (row) => formatMillis(row.duration_ms),
      },
      {
        key: 'peak_rss_mb',
        header: '峰值内存',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.peak_rss_mb ?? -1,
        render: (row) => (typeof row.peak_rss_mb === 'number' ? `${formatInteger(row.peak_rss_mb)} MB` : '—'),
      },
      {
        key: 'created_at',
        header: '时间',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.created_at ?? 0,
        render: (row) => formatClock(row.created_at),
      },
    ],
    [onJumpNode],
  );

  const creditColumns = useMemo<Array<DataColumn<CreditMember>>>(
    () => [
      {
        key: 'member',
        header: '成员',
        mono: true,
        sortValue: (row) => row.member,
        render: (row) => row.member,
      },
      {
        key: 'total_score',
        header: '总分',
        align: 'right',
        mono: true,
        sortValue: (row) => row.total_score,
        render: (row) => Number(row.total_score.toFixed(2)).toLocaleString('zh-CN'),
      },
      {
        key: 'share_pct',
        header: '贡献占比',
        align: 'right',
        mono: true,
        sortValue: (row) => row.share_pct,
        render: (row) => formatPercent(row.share_pct),
      },
      {
        key: 'verified_leaves',
        header: '已验叶子',
        align: 'right',
        mono: true,
        sortValue: (row) => row.verified_leaves,
        render: (row) => formatInteger(row.verified_leaves),
      },
      {
        key: 'accepted_decompositions',
        header: '采纳拆解',
        align: 'right',
        mono: true,
        sortValue: (row) => row.accepted_decompositions,
        render: (row) => formatInteger(row.accepted_decompositions),
      },
      {
        key: 'assisted_handoffs',
        header: '协助交接',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.assisted_handoffs,
        render: (row) => formatInteger(row.assisted_handoffs),
      },
      {
        key: 'active_minutes',
        header: '活跃时长',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.active_minutes,
        render: (row) => `${formatInteger(row.active_minutes)} 分`,
      },
      {
        key: 'verify_calls',
        header: '验证次数',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.verify_calls,
        render: (row) => formatInteger(row.verify_calls),
      },
    ],
    [],
  );

  return (
    <div className="stack">
      {showHistory && (
        <section className="card stack" aria-label="验证运行记录">
          <div className="section-head">
            <h2>验证运行记录</h2>
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={verificationsQuery.refresh}
              disabled={verificationsQuery.loading}
            >
              {verificationsQuery.loading ? '刷新中…' : '刷新'}
            </button>
          </div>

          {verificationsQuery.error && runs.length === 0 ? (
            verificationsQuery.error instanceof ApiError && verificationsQuery.error.status === 404 ? (
              <p className="hint">当前 Host 已停用历史验证运行明细接口，请查看下方任务贡献明细。</p>
            ) : (
              <div className="empty-state" role="alert">
                <p>读取验证记录失败：{errorMessage(verificationsQuery.error)}</p>
                <button type="button" className="button button-small" onClick={verificationsQuery.refresh}>
                  重试
                </button>
              </div>
            )
          ) : (
            <DataTable
              rows={runs}
              columns={runColumns}
              rowKey={(row) => `${row.run_id ?? 'run'}-${row.node_id ?? 'none'}-${row.created_at ?? 0}`}
              label="验证运行记录"
              searchable
              searchPlaceholder="筛选节点、档位或后端…"
              pageSize={15}
              loading={verificationsQuery.loading && runs.length === 0}
              empty="暂无验证运行记录"
            />
          )}
        </section>
      )}
      <section className="card stack" aria-label={title}>
        <div className="section-head">
          <h2>{title}</h2>
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={creditsQuery.refresh}
            disabled={creditsQuery.loading}
          >
            {creditsQuery.loading ? '刷新中…' : '刷新'}
          </button>
        </div>

        {creditsQuery.error && !creditsQuery.data ? (
          <div className="empty-state" role="alert">
            <p>读取贡献明细失败：{errorMessage(creditsQuery.error)}</p>
            <button type="button" className="button button-small" onClick={creditsQuery.refresh}>
              重试
            </button>
          </div>
        ) : (
          <>
            {contributors ? (
              <DataTable
                rows={contributors}
                columns={contributorColumns}
                rowKey={(row) => JSON.stringify([row.contributor, row.model_id, row.model_family, row.harness, row.harness_version])}
                label="贡献明细表"
                searchable
                searchPlaceholder="搜索贡献者、模型或 Harness…"
                pageSize={15}
                empty="暂无贡献记录"
              />
            ) : (
              <DataTable
                rows={members}
                columns={creditColumns}
                rowKey={(row) => row.member}
                label="贡献分明细表"
                searchable
                searchPlaceholder="搜索成员…"
                pageSize={15}
                loading={creditsQuery.loading && members.length === 0}
                empty="暂无成员贡献统计"
              />
            )}
            {creditsQuery.data?.attribution_markdown ? (
              <div className="wb-subcard stack" data-gap="sm">
                <div className="cluster" style={{ justifyContent: 'space-between' }}>
                  <strong>贡献鸣谢文本（Markdown）</strong>
                  <CopyButton text={creditsQuery.data.attribution_markdown} label="贡献鸣谢" />
                </div>
                <pre className="wb-pre-plain">{creditsQuery.data.attribution_markdown}</pre>
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
