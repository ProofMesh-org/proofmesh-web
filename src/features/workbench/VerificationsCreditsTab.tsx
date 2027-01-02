/* Sub-tab 5: Task contribution credits via shared DataTable. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '@/api/client';
import { hasPlannerCapability } from '@/api/config';
import { reads } from '@/api/endpoints';
import type { CreditMember, TaskContributor, TaskCredits, TaskDetail } from '@/api/types';
import { CopyButton, DataTable, type DataColumn } from '@/components/ui';
import { formatInteger, formatPercent } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';

export type MarkdownBodyComponent = typeof import('@/components/MarkdownPreview').MarkdownBody;

let resolvedMarkdownBody: MarkdownBodyComponent | null = null;
let pendingMarkdownBody: Promise<MarkdownBodyComponent> | null = null;

function ensureMarkdownBody(): Promise<MarkdownBodyComponent> {
  if (resolvedMarkdownBody) return Promise.resolve(resolvedMarkdownBody);
  if (!pendingMarkdownBody) {
    pendingMarkdownBody = import('@/components/MarkdownPreview')
      .then((mod) => {
        resolvedMarkdownBody = mod.MarkdownBody;
        return mod.MarkdownBody;
      })
      .catch((err) => {
        pendingMarkdownBody = null;
        throw err;
      });
  }
  return pendingMarkdownBody;
}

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

const creditColumns: Array<DataColumn<CreditMember>> = [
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
];

function contributorRowKey(row: TaskContributor): string {
  return `${row.contributor}\0${row.model_id ?? ''}\0${row.model_family ?? ''}\0${row.harness ?? ''}\0${row.harness_version ?? ''}`;
}

function contributorSearchText(row: TaskContributor): string {
  return `${row.contributor} ${row.model_id ?? ''} ${row.model_family ?? ''} ${row.harness ?? ''} ${row.harness_version ?? ''}`;
}

function creditMemberSearchText(row: CreditMember): string {
  return row.member;
}

const EMPTY_CREDIT_MEMBERS: CreditMember[] = [];

export interface VerificationsCreditsTabProps {
  task: TaskDetail;
  onJumpNode?: (nodeId: string) => void;
  /** Optional loader override used to exercise chunk-failure recovery in tests. */
  loadMarkdownBody?: () => Promise<MarkdownBodyComponent>;
}

export function VerificationsCreditsTab({
  task,
  loadMarkdownBody = ensureMarkdownBody,
}: VerificationsCreditsTabProps) {
  const { client, authEpoch, bootstrap } = useSession();
  const hasPlanner = hasPlannerCapability(bootstrap);
  const usesDefaultLoader = loadMarkdownBody === ensureMarkdownBody;
  const [attributionView, setAttributionView] = useState<'markdown' | 'preview'>('markdown');
  const attributionTabsRef = useSlidingIndicator<HTMLDivElement>(attributionView);
  const [MarkdownBodyView, setMarkdownBodyView] = useState<MarkdownBodyComponent | null>(
    () => (usesDefaultLoader ? resolvedMarkdownBody : null),
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const inFlightRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const requestMarkdownBody = useCallback(() => {
    if (MarkdownBodyView) return;
    if (usesDefaultLoader && resolvedMarkdownBody) {
      setMarkdownBodyView(() => resolvedMarkdownBody);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    if (inFlightRef.current) return;
    setPreviewLoading(true);
    setPreviewError(null);
    const run = loadMarkdownBody()
      .then((Component) => {
        if (!mountedRef.current) return;
        setMarkdownBodyView(() => Component);
        setPreviewError(null);
        setPreviewLoading(false);
      })
      .catch((err) => {
        if (!mountedRef.current) return;
        setPreviewError(errorMessage(err));
        setPreviewLoading(false);
      })
      .finally(() => {
        inFlightRef.current = null;
      });
    inFlightRef.current = run;
  }, [MarkdownBodyView, loadMarkdownBody, usesDefaultLoader]);

  const creditsQuery = useQuery<TaskCredits>({
    key: hasPlanner ? `wb-credits:${task.task_id}:${authEpoch}` : null,
    enabled: hasPlanner,
    fetcher: (signal) => reads.taskCredits(client, task.task_id, signal),
  });

  const members = creditsQuery.data?.members ?? EMPTY_CREDIT_MEMBERS;
  const contributors = creditsQuery.data?.contributors;
  const attributionMarkdown = creditsQuery.data?.attribution_markdown ?? '';
  const title = useMemo(
    () => (creditsQuery.data?.members && !contributors ? '任务贡献分明细' : '任务贡献明细'),
    [creditsQuery.data?.members, contributors],
  );

  useEffect(() => {
    if (!attributionMarkdown || MarkdownBodyView || previewError) return;
    requestMarkdownBody();
  }, [attributionMarkdown, MarkdownBodyView, previewError, requestMarkdownBody]);

  const openPreview = () => {
    setAttributionView('preview');
    if (!MarkdownBodyView) requestMarkdownBody();
  };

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
                rowKey={contributorRowKey}
                label="贡献明细表"
                searchable
                searchText={contributorSearchText}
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
                searchText={creditMemberSearchText}
                searchPlaceholder="搜索成员…"
                pageSize={10}
                loading={creditsQuery.loading && members.length === 0}
                empty="暂无成员贡献统计"
              />
            )}
            {attributionMarkdown ? (
              <div className="wb-subcard stack" data-gap="sm">
                <div className="cluster" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <strong>贡献鸣谢文本（Markdown）</strong>
                  <div className="cluster" style={{ gap: 8 }}>
                    <div ref={attributionTabsRef} className="editor-tabs sliding-tabs" role="tablist" aria-label="贡献鸣谢展示方式" style={{ marginBottom: 0 }}>
                      <span className="sliding-indicator" aria-hidden="true" />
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
                        onMouseEnter={requestMarkdownBody}
                        onFocus={requestMarkdownBody}
                        onClick={openPreview}
                      >
                        预览
                      </button>
                    </div>
                    <CopyButton text={attributionMarkdown} label="贡献鸣谢" />
                  </div>
                </div>
                {attributionView === 'preview' ? (
                  MarkdownBodyView ? (
                    <MarkdownBodyView source={attributionMarkdown} className="wb-note-body" />
                  ) : previewError && !previewLoading ? (
                    <div className="empty-state" role="alert">
                      <p>加载预览组件失败：{previewError}</p>
                      <div className="cluster" style={{ gap: 8 }}>
                        <button type="button" className="button button-small" onClick={requestMarkdownBody}>
                          重试加载预览
                        </button>
                        <button
                          type="button"
                          className="button button-small button-quiet"
                          onClick={() => setAttributionView('markdown')}
                        >
                          查看原始 Markdown
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="wb-note-body muted" role="status">
                      正在加载预览组件…
                    </div>
                  )
                ) : (
                  <pre className="wb-pre-plain">{attributionMarkdown}</pre>
                )}
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
