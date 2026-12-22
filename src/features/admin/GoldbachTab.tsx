/* Tab 6: Goldbach 同步 (goldbach)
 *
 * Reads GET /api/admin/goldbach (gateway sync plan) and GET /api/admin/goldbach/catalogue.
 * Clicking a gap opens a detail Modal calling GET /api/admin/goldbach/{gap}(?submit_format=).
 * Supports creating a catalogue task (POST /api/admin/goldbach/catalogue) and updating
 * catalogue item policy (POST /api/admin/goldbach/catalogue/{task_id}).
 */

import { useMemo, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type {
  AdminOverview,
  GatewayJob,
  GoldbachCatalogue,
  GoldbachGap,
  GoldbachPlan,
} from '@/api/types';
import { Badge, DataTable, LeanCode, Modal, useToast, type DataColumn } from '@/components/ui';
import { formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { formatTimestamp, GATEWAY_STATES, isGoldbachGapId } from './utils';

interface CatalogueRow {
  task_id: string;
  root: string | null;
  dispatch_enabled: boolean;
  priority: number;
  catalogue_paused: boolean;
  tags: string[];
  isCandidate: boolean;
}

export interface GoldbachTabProps {
  overview: AdminOverview | null;
  onRefreshOverview: () => void;
}

export function GoldbachTab({ overview, onRefreshOverview }: GoldbachTabProps) {
  const { client, authEpoch } = useSession();
  const toast = useToast();

  /* Selected gap for detail modal */
  const [selectedGap, setSelectedGap] = useState<string | null>(null);
  const [submitFormat, setSubmitFormat] = useState<'source' | 'kproof'>('source');

  /* Create catalogue task modal */
  const [createOpen, setCreateOpen] = useState(false);
  const [newTaskId, setNewTaskId] = useState('');
  const [newModule, setNewModule] = useState('');
  const [newStatement, setNewStatement] = useState('');
  const [newPrelude, setNewPrelude] = useState('');
  const [newPriority, setNewPriority] = useState('20');
  const [newTags, setNewTags] = useState('goldbach');
  const [newDispatch, setNewDispatch] = useState(true);
  const [newPaused, setNewPaused] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  /* Edit policy modal */
  const [policyRow, setPolicyRow] = useState<CatalogueRow | null>(null);
  const [policyPaused, setPolicyPaused] = useState(false);
  const [policyPriority, setPolicyPriority] = useState('20');
  const [policyTags, setPolicyTags] = useState('');
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyError, setPolicyError] = useState('');
  const [policyConflict, setPolicyConflict] = useState(false);

  const planQuery = useQuery<GoldbachPlan>({
    key: `admin-goldbach-plan:${authEpoch}`,
    fetcher: (signal) => reads.goldbachPlan(client, signal),
  });

  const catalogueQuery = useQuery<GoldbachCatalogue>({
    key: `admin-goldbach-catalogue:${authEpoch}`,
    fetcher: (signal) => reads.goldbachCatalogue(client, signal),
  });

  const gapQuery = useQuery<GoldbachGap>({
    key: selectedGap ? `admin-goldbach-gap:${authEpoch}:${selectedGap}:${submitFormat}` : null,
    enabled: Boolean(selectedGap),
    fetcher: (signal) => reads.goldbachGap(client, selectedGap!, submitFormat, signal),
  });

  const plan = planQuery.data;
  const candidateSet = useMemo(() => new Set(plan?.candidates ?? []), [plan?.candidates]);

  const catalogueRows = useMemo<CatalogueRow[]>(() => {
    const map = catalogueQuery.data ?? {};
    return Object.entries(map)
      .map(([taskId, entry]) => ({
        task_id: taskId,
        root: entry.root ?? null,
        dispatch_enabled: Boolean(entry.dispatch_enabled),
        priority: entry.priority ?? 10,
        catalogue_paused: Boolean(entry.catalogue_paused),
        tags: entry.tags ?? [],
        isCandidate: candidateSet.has(taskId),
      }))
      .sort((a, b) => b.priority - a.priority || a.task_id.localeCompare(b.task_id));
  }, [catalogueQuery.data, candidateSet]);

  const refreshAll = () => {
    planQuery.refresh();
    catalogueQuery.refresh();
    onRefreshOverview();
  };

  const openGapDetail = (gapId: string) => {
    const defaultFmt = plan?.submit_format === 'kproof' ? 'kproof' : 'source';
    setSubmitFormat(defaultFmt);
    setSelectedGap(gapId);
  };

  const openCreateModal = () => {
    setNewTaskId('');
    setNewModule('');
    setNewStatement('');
    setNewPrelude('');
    setNewPriority('20');
    setNewTags('goldbach');
    setNewDispatch(true);
    setNewPaused(false);
    setCreateError('');
    setCreateOpen(true);
  };

  const handleCreateCatalogue = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (createBusy) return;
    setCreateError('');
    const trimmedId = newTaskId.trim();
    const trimmedModule = newModule.trim();
    const trimmedStatement = newStatement.trim();
    if (trimmedId && !isGoldbachGapId(trimmedId)) {
      setCreateError('目录任务 ID 须满足 Goldbach gap 格式（例如 L-gap-001，仅限小写字母与数字）。');
      return;
    }
    if (!trimmedModule) {
      setCreateError('请填写 Lean 模块名。');
      return;
    }
    if (!trimmedStatement) {
      setCreateError('请填写冻结命题（frozen_statement）。');
      return;
    }
    const prio = Number(newPriority);
    if (!Number.isInteger(prio) || prio < 1 || prio > 100) {
      setCreateError('优先级须为 1 至 100 的整数。');
      return;
    }
    const parsedTags = newTags
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    setCreateBusy(true);
    try {
      const created = await commands.createCatalogueTask(client, {
        ...(trimmedId ? { task_id: trimmedId } : {}),
        module_name: trimmedModule,
        frozen_statement: trimmedStatement,
        ...(newPrelude.trim() ? { shared_prelude: newPrelude.trim() } : {}),
        priority: prio,
        tags: parsedTags,
        dispatch_enabled: newDispatch,
        catalogue_paused: newPaused,
      });
      toast.show(`已创建 Goldbach 目录项 ${created.task_id}`, { tone: 'success' });
      setCreateOpen(false);
      refreshAll();
    } catch (err) {
      const msg = errorMessage(err);
      setCreateError(msg);
      toast.show(`创建目录项失败：${msg}`, { tone: 'error' });
    } finally {
      setCreateBusy(false);
    }
  };

  const openPolicyModal = (row: CatalogueRow) => {
    setPolicyRow(row);
    setPolicyPaused(row.catalogue_paused);
    setPolicyPriority(String(row.priority));
    setPolicyTags(row.tags.join(', '));
    setPolicyError('');
    setPolicyConflict(false);
  };

  const handleSavePolicy = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!policyRow || policyBusy) return;
    setPolicyError('');
    setPolicyConflict(false);
    const prio = Number(policyPriority);
    if (!Number.isInteger(prio) || prio < 1 || prio > 100) {
      setPolicyError('优先级须为 1 至 100 的整数。');
      return;
    }
    const parsedTags = policyTags
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    setPolicyBusy(true);
    try {
      await commands.updateCataloguePolicy(client, policyRow.task_id, {
        catalogue_paused: policyPaused,
        priority: prio,
        tags: parsedTags,
        expected_tags: policyRow.tags,
      });
      toast.show(`已更新 ${policyRow.task_id} 的目录策略`, { tone: 'success' });
      setPolicyRow(null);
      refreshAll();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setPolicyConflict(true);
        setPolicyError('该目录项的标签已被其他管理员更新（409 冲突），请先刷新后再保存。');
      } else {
        const msg = errorMessage(err);
        setPolicyError(msg);
        toast.show(`更新目录策略失败：${msg}`, { tone: 'error' });
      }
    } finally {
      setPolicyBusy(false);
    }
  };

  const catalogueColumns: Array<DataColumn<CatalogueRow>> = [
    {
      key: 'task_id',
      header: 'Gap ID',
      mono: true,
      sortValue: (row) => row.task_id,
      render: (row) => (
        <button
          type="button"
          className="admin-link-button"
          onClick={(event) => {
            event.stopPropagation();
            openGapDetail(row.task_id);
          }}
        >
          {row.task_id}
        </button>
      ),
    },
    {
      key: 'priority',
      header: '优先级',
      align: 'right',
      mono: true,
      sortValue: (row) => row.priority,
      render: (row) => formatInteger(row.priority),
    },
    {
      key: 'status',
      header: '目录状态',
      render: (row) => (
        <div className="admin-badge-list">
          <Badge tone={row.catalogue_paused ? 'pit' : 'flesh'}>{row.catalogue_paused ? '已暂停' : '同步中'}</Badge>
          <Badge tone={row.dispatch_enabled ? 'skin' : 'muted'}>{row.dispatch_enabled ? '可派发' : '停派'}</Badge>
          {row.isCandidate ? <Badge tone="flesh">候选池</Badge> : null}
        </div>
      ),
    },
    {
      key: 'tags',
      header: '标签',
      render: (row) =>
        row.tags.length > 0 ? (
          <div className="admin-badge-list">
            {row.tags.map((tag) => (
              <Badge key={tag} tone="muted">
                {tag}
              </Badge>
            ))}
          </div>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      key: 'root',
      header: '根节点',
      mono: true,
      hideOnMobile: true,
      render: (row) => row.root ?? '—',
    },
    {
      key: 'actions',
      header: '操作',
      render: (row) => (
        <div className="admin-cell-actions">
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={(event) => {
              event.stopPropagation();
              openGapDetail(row.task_id);
            }}
          >
            查看详情
          </button>
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={(event) => {
              event.stopPropagation();
              openPolicyModal(row);
            }}
          >
            调整策略
          </button>
        </div>
      ),
    },
  ];

  const gatewayJobs = overview?.gateway?.jobs ?? [];
  const gatewayColumns: Array<DataColumn<GatewayJob>> = [
    {
      key: 'task',
      header: '题目',
      mono: true,
      render: (row) => (
        <button type="button" className="admin-link-button" onClick={() => openGapDetail(row.task)}>
          {row.task}
        </button>
      ),
    },
    { key: 'account', header: '提交账号', mono: true, hideOnMobile: true, render: (row) => row.account },
    {
      key: 'state',
      header: '状态',
      render: (row) => (
        <Badge tone={row.state === 'accepted' ? 'flesh' : row.state === 'rejected' || row.state === 'error' ? 'pit' : 'skin'}>
          {GATEWAY_STATES[row.state] ?? row.state}
        </Badge>
      ),
    },
    { key: 'version', header: '版本', mono: true, align: 'right', render: (row) => String(row.version ?? '—') },
    {
      key: 'receipt',
      header: '主站回执',
      mono: true,
      hideOnMobile: true,
      render: (row) => (row.published_sha ? row.published_sha.slice(0, 12) : row.submission_id ?? '—'),
    },
    {
      key: 'diagnostic',
      header: '诊断',
      render: (row) => <div className="admin-cell-wrap">{row.diagnostic || '—'}</div>,
    },
  ];

  return (
    <div className="admin-panel">
      {/* Gateway sync plan */}
      <section className="card" aria-labelledby="admin-goldbach-plan-heading">
        <div className="card-head">
          <h2 id="admin-goldbach-plan-heading">Goldbach 网关同步计划</h2>
          <div className="cluster">
            <button type="button" className="button button-primary button-small" onClick={openCreateModal}>
              新建目录项
            </button>
            <button type="button" className="button button-small button-quiet" onClick={refreshAll}>
              刷新
            </button>
          </div>
        </div>

        {planQuery.error ? (
          <p className="field-error" role="alert">
            读取网关同步计划失败：{errorMessage(planQuery.error)}
          </p>
        ) : (
          <dl className="stats">
            <div className="stat">
              <dt>提交账号</dt>
              <dd>
                <span className="stat-value stat-text">{plan?.account || '未配置'}</span>
              </dd>
            </div>
            <div className="stat">
              <dt>同步模式</dt>
              <dd>
                <span className="stat-value stat-text">{plan?.mode || '—'}</span>
              </dd>
            </div>
            <div className="stat">
              <dt>提交格式</dt>
              <dd>
                <span className="stat-value stat-text">{plan?.submit_format || '—'}</span>
              </dd>
            </div>
            <div className="stat">
              <dt>候选池题数</dt>
              <dd>
                <span className="stat-value">{formatInteger(plan?.candidates?.length ?? 0)}</span>
                <small>目录共 {formatInteger(catalogueRows.length)} 题</small>
              </dd>
            </div>
          </dl>
        )}

        {gatewayJobs.length > 0 ? (
          <div style={{ marginTop: 22 }}>
            <DataTable
              rows={gatewayJobs}
              columns={gatewayColumns}
              rowKey={(row) => `${row.task}:${row.version ?? ''}:${row.submission_id ?? ''}`}
              caption={overview?.gateway?.at ? `最近网关作业 · 更新于 ${formatTimestamp(overview.gateway.at)}` : '最近网关作业'}
              pageSize={0}
            />
          </div>
        ) : null}
      </section>

      {/* Catalogue list */}
      <section className="card" aria-labelledby="admin-goldbach-catalogue-heading">
        <div className="card-head">
          <h2 id="admin-goldbach-catalogue-heading">Goldbach 目录列表</h2>
          <span className="card-meta">{catalogueRows.length} 项</span>
        </div>
        {catalogueQuery.error ? (
          <p className="field-error" role="alert">
            读取目录失败：{errorMessage(catalogueQuery.error)}
          </p>
        ) : (
          <DataTable
            rows={catalogueRows}
            columns={catalogueColumns}
            rowKey={(row) => row.task_id}
            label="Goldbach 目录"
            searchable
            searchPlaceholder="按 Gap ID 或标签筛选…"
            searchText={(row) => `${row.task_id} ${row.tags.join(' ')} ${row.root ?? ''}`}
            loading={catalogueQuery.loading && !catalogueQuery.data}
            empty="暂无 Goldbach 目录项"
            onRowClick={(row) => openGapDetail(row.task_id)}
            pageSize={20}
          />
        )}
      </section>

      {/* Gap Detail Modal */}
      <Modal
        open={Boolean(selectedGap)}
        onClose={() => setSelectedGap(null)}
        title={selectedGap ? `Goldbach Gap 详情 · ${selectedGap}` : 'Gap 详情'}
        size="lg"
        footer={
          <button type="button" className="button button-small" onClick={() => setSelectedGap(null)}>
            关闭
          </button>
        }
      >
        {selectedGap ? (
          <div className="stack">
            <div className="cluster">
              <span className="field-label">查看格式：</span>
              <button
                type="button"
                className={`button button-small ${submitFormat === 'source' ? 'button-primary' : 'button-quiet'}`}
                onClick={() => setSubmitFormat('source')}
              >
                source（源码）
              </button>
              <button
                type="button"
                className={`button button-small ${submitFormat === 'kproof' ? 'button-primary' : 'button-quiet'}`}
                onClick={() => setSubmitFormat('kproof')}
              >
                kproof（证书）
              </button>
            </div>

            {gapQuery.loading && !gapQuery.data ? (
              <div className="card skeleton-card" aria-busy="true" />
            ) : gapQuery.error ? (
              <p className="field-error" role="alert">
                读取 Gap 详情失败：{errorMessage(gapQuery.error)}
              </p>
            ) : gapQuery.data ? (
              <div className="stack">
                <dl className="kv">
                  <dt>任务 ID</dt>
                  <dd>{gapQuery.data.task_id}</dd>
                  <dt>模块</dt>
                  <dd>{gapQuery.data.module_name ?? '—'}</dd>
                  <dt>状态</dt>
                  <dd>
                    <div className="admin-badge-list">
                      <Badge tone={gapQuery.data.status === 'MERGED' ? 'flesh' : 'skin'}>
                        {gapQuery.data.status ?? '—'}
                      </Badge>
                      <Badge tone={gapQuery.data.certificate_ready ? 'flesh' : 'muted'}>
                        {gapQuery.data.certificate_ready ? '证书就绪' : '证书未就绪'}
                      </Badge>
                      {gapQuery.data.catalogue_paused ? <Badge tone="pit">目录已暂停</Badge> : null}
                    </div>
                  </dd>
                  <dt>进度</dt>
                  <dd>
                    已验证叶子 {formatInteger(gapQuery.data.progress?.verified_leaves)} /{' '}
                    {formatInteger(gapQuery.data.progress?.total_leaves)} · 开放{' '}
                    {formatInteger(gapQuery.data.progress?.open_nodes)} · 租约{' '}
                    {formatInteger(gapQuery.data.progress?.leased_nodes)}
                  </dd>
                  <dt>合并版本 / 格式</dt>
                  <dd>
                    v{gapQuery.data.merge_version ?? 0} · {gapQuery.data.submit_format ?? submitFormat}
                  </dd>
                  {gapQuery.data.imports?.length ? (
                    <>
                      <dt>依赖导入</dt>
                      <dd>{gapQuery.data.imports.join(', ')}</dd>
                    </>
                  ) : null}
                </dl>

                {gapQuery.data.frozen_statement ? (
                  <LeanCode
                    code={gapQuery.data.frozen_statement}
                    title="冻结命题 (frozen_statement)"
                    maxHeight={200}
                    copyLabel="冻结命题"
                  />
                ) : null}

                {gapQuery.data.source ? (
                  <LeanCode
                    code={gapQuery.data.source}
                    title={`提交源码 (${gapQuery.data.submit_format ?? submitFormat})`}
                    maxHeight={260}
                    copyLabel="提交源码"
                  />
                ) : (
                  <p className="hint">当前状态下尚未生成可提交的源码或证书。</p>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* Create Catalogue Task Modal */}
      <Modal
        open={createOpen}
        onClose={() => {
          if (!createBusy) setCreateOpen(false);
        }}
        title="新建 Goldbach 目录项"
        size="md"
        footer={
          <>
            <button
              type="button"
              className="button button-small button-quiet"
              disabled={createBusy}
              onClick={() => setCreateOpen(false)}
            >
              取消
            </button>
            <button
              type="submit"
              form="admin-goldbach-create-form"
              className="button button-primary button-small"
              disabled={createBusy}
            >
              {createBusy ? '创建中…' : '创建目录项'}
            </button>
          </>
        }
      >
        <form id="admin-goldbach-create-form" className="stack" onSubmit={(event) => void handleCreateCatalogue(event)}>
          <div className="form-grid">
            <label className="field">
              <span className="field-label">Gap 任务 ID（可选）</span>
              <input
                type="text"
                className="input"
                placeholder="例如 L-gap-001（留空自动生成）"
                disabled={createBusy}
                value={newTaskId}
                onChange={(event) => setNewTaskId(event.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">Lean 模块名</span>
              <input
                type="text"
                className="input"
                required
                placeholder="例如 Goldbach.Gap.Case01"
                disabled={createBusy}
                value={newModule}
                onChange={(event) => setNewModule(event.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">优先级 (1-100)</span>
              <input
                type="number"
                className="input"
                min={1}
                max={100}
                step={1}
                required
                disabled={createBusy}
                value={newPriority}
                onChange={(event) => setNewPriority(event.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">标签（逗号分隔）</span>
              <input
                type="text"
                className="input"
                placeholder="goldbach, priority"
                disabled={createBusy}
                value={newTags}
                onChange={(event) => setNewTags(event.target.value)}
              />
            </label>
            <label className="field field-wide">
              <span className="field-label">冻结命题（frozen_statement）</span>
              <textarea
                className="textarea admin-mono-textarea"
                rows={4}
                required
                placeholder="theorem gap_case : True := trivial"
                disabled={createBusy}
                value={newStatement}
                onChange={(event) => setNewStatement(event.target.value)}
              />
            </label>
            <label className="field field-wide">
              <span className="field-label">共享前导（shared_prelude，可选）</span>
              <textarea
                className="textarea admin-mono-textarea"
                rows={3}
                placeholder="原生任务请留空"
                disabled={createBusy}
                value={newPrelude}
                onChange={(event) => setNewPrelude(event.target.value)}
              />
              <span className="field-hint">原生任务请留空（v4 服务端不支持非空 shared_prelude）。</span>
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={newDispatch}
                disabled={createBusy}
                onChange={(event) => setNewDispatch(event.target.checked)}
              />
              <span>允许任务派发</span>
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={newPaused}
                disabled={createBusy}
                onChange={(event) => setNewPaused(event.target.checked)}
              />
              <span>创建时暂停目录同步</span>
            </label>
          </div>
          {createError ? (
            <p className="field-error" role="alert">
              {createError}
            </p>
          ) : null}
        </form>
      </Modal>

      {/* Edit Catalogue Policy Modal */}
      <Modal
        open={Boolean(policyRow)}
        onClose={() => {
          if (!policyBusy) setPolicyRow(null);
        }}
        title={policyRow ? `调整目录策略 · ${policyRow.task_id}` : '调整目录策略'}
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="button button-small button-quiet"
              disabled={policyBusy}
              onClick={() => setPolicyRow(null)}
            >
              取消
            </button>
            <button
              type="submit"
              form="admin-goldbach-policy-form"
              className="button button-primary button-small"
              disabled={policyBusy}
            >
              {policyBusy ? '保存中…' : '保存策略'}
            </button>
          </>
        }
      >
        {policyRow ? (
          <form id="admin-goldbach-policy-form" className="stack" onSubmit={(event) => void handleSavePolicy(event)}>
            {policyConflict ? (
              <div className="admin-conflict" role="alert">
                <span>{policyError}</span>
                <button
                  type="button"
                  className="button button-small button-primary"
                  onClick={() => {
                    setPolicyRow(null);
                    refreshAll();
                  }}
                >
                  关闭并刷新
                </button>
              </div>
            ) : null}

            <label className="checkbox-row">
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={policyPaused}
                disabled={policyBusy}
                onChange={(event) => setPolicyPaused(event.target.checked)}
              />
              <span>暂停目录同步与候选入池（catalogue_paused）</span>
            </label>

            <label className="field">
              <span className="field-label">优先级 (1-100)</span>
              <input
                type="number"
                className="input"
                min={1}
                max={100}
                step={1}
                required
                disabled={policyBusy}
                value={policyPriority}
                onChange={(event) => setPolicyPriority(event.target.value)}
              />
            </label>

            <div className="field">
              <label htmlFor="admin-goldbach-policy-tags" className="field-label">
                标签（逗号分隔）
              </label>
              <input
                id="admin-goldbach-policy-tags"
                type="text"
                className="input"
                disabled={policyBusy}
                value={policyTags}
                onChange={(event) => setPolicyTags(event.target.value)}
              />
              <span className="field-hint">保存时自动附带 expected_tags 防止并发覆盖。</span>
            </div>

            {policyError && !policyConflict ? (
              <p className="field-error" role="alert">
                {policyError}
              </p>
            ) : null}
          </form>
        ) : null}
      </Modal>
    </div>
  );
}
