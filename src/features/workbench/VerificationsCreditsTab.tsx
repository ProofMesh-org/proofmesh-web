/* Sub-tab 5: Task contribution credits via shared DataTable. */

import { useMemo, useState } from 'react';
import { errorMessage } from '@/api/client';
import { hasPlannerCapability } from '@/api/config';
import { reads } from '@/api/endpoints';
import type { CreditMember, TaskContributor, TaskCredits, TaskDetail } from '@/api/types';
import { MarkdownBody } from '@/components/MarkdownPreview';
import { CopyButton, DataTable, type DataColumn } from '@/components/ui';
import { formatInteger, formatPercent } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';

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
  onJumpNode?: (nodeId: string) => void;
}

export function VerificationsCreditsTab({ task }: VerificationsCreditsTabProps) {
  const { client, authEpoch, bootstrap } = useSession();
  const hasPlanner = hasPlannerCapability(bootstrap);
  const [attributionView, setAttributionView] = useState<'markdown' | 'preview'>('markdown');

  const creditsQuery = useQuery<TaskCredits>({
    key: hasPlanner ? `wb-credits:${task.task_id}:${authEpoch}` : null,
    enabled: hasPlanner,
    fetcher: (signal) => reads.taskCredits(client, task.task_id, signal),
  });

  const members = creditsQuery.data?.members ?? [];
  const contributors = creditsQuery.data?.contributors;
  const title = creditsQuery.data?.members && !contributors ? '任务贡献分明细' : '任务贡献明细';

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
      <section className="card stack" aria-label={title}>
        <div className="section-head">
          <h2>{title}</h2>
          {hasPlanner ? (
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={creditsQuery.refresh}
              disabled={creditsQuery.loading}
            >
              {creditsQuery.loading ? '刷新中…' : '刷新'}
            </button>
          ) : null}
        </div>

        {!hasPlanner ? (
          <div className="empty-state" role="status">
            <p className="muted">
              当前 Host 未启用 planner 能力组，暂不可查询任务贡献明细。
            </p>
          </div>
        ) : creditsQuery.error && !creditsQuery.data ? (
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
                pageSize={10}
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
                pageSize={10}
                loading={creditsQuery.loading && members.length === 0}
                empty="暂无成员贡献统计"
              />
            )}
            {creditsQuery.data?.attribution_markdown ? (
              <div className="wb-subcard stack" data-gap="sm">
                <div className="cluster" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <strong>贡献鸣谢文本（Markdown）</strong>
                  <div className="cluster" style={{ gap: 8 }}>
                    <div className="editor-tabs" role="tablist" aria-label="贡献鸣谢展示方式" style={{ marginBottom: 0 }}>
                      <button
                        type="button"
                        role="tab"
                        className="editor-tab"
                        aria-selected={attributionView === 'markdown'}
                        onClick={() => setAttributionView('markdown')}
                      >
                        Markdown
                      </button>
                      <button
                        type="button"
                        role="tab"
                        className="editor-tab"
                        aria-selected={attributionView === 'preview'}
                        onClick={() => setAttributionView('preview')}
                      >
                        预览
                      </button>
                    </div>
                    <CopyButton text={creditsQuery.data.attribution_markdown} label="贡献鸣谢" />
                  </div>
                </div>
                {attributionView === 'preview' ? (
                  <MarkdownBody source={creditsQuery.data.attribution_markdown} className="wb-note-body" />
                ) : (
                  <pre className="wb-pre-plain">{creditsQuery.data.attribution_markdown}</pre>
                )}
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
