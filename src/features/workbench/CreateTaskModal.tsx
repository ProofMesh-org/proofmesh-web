/* Modal form for creating a new proof task (POST /api/tasks). */

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { hasPlannerFlow } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import type { CreateTaskBody, TaskDetail } from '@/api/types';
import { Modal, useToast } from '@/components/ui';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { useQuery, useRetryCountdown } from '@/core/hooks';
import { useSession } from '@/core/session';
import { parseListInput } from './utils';

export interface CreateTaskModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (task: TaskDetail) => void;
}

export function CreateTaskModal({ open, onClose, onCreated }: CreateTaskModalProps) {
  const { client, isAdmin, memberId, bootstrap, authEpoch, canCreateTask } = useSession();
  const toast = useToast();
  const firstRef = useRef<HTMLInputElement>(null);
  const quotaErrorRef = useRef<HTMLDivElement>(null);

  const [taskId, setTaskId] = useState('');
  const [moduleName, setModuleName] = useState('');
  const [frozenStatement, setFrozenStatement] = useState('');
  const [priority, setPriority] = useState('10');
  const [importsRaw, setImportsRaw] = useState('Mathlib');
  const [allowedImportsRaw, setAllowedImportsRaw] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [ownerPlanner, setOwnerPlanner] = useState('');
  const [coPlannersRaw, setCoPlannersRaw] = useState('');
  const [dispatchEnabled, setDispatchEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [rateError, setRateError] = useState<ApiError | null>(null);
  const plannerFlow = hasPlannerFlow(bootstrap);
  const quota = useQuery({
    key: open && canCreateTask && plannerFlow && memberId && !isAdmin ? `wb-create-quota:${authEpoch}:${memberId}` : null,
    fetcher: (signal) => reads.plannerStatus(client, signal),
  });
  // A quota may have been revoked since the dialog opened. A zero limit
  // has no time-based reset, even when retry_after_seconds is also zero.
  const disabledByPolicy = quota.data?.hourly_task_limit === 0
    || (rateError?.body as { limit_per_hour?: number } | undefined)?.limit_per_hour === 0;
  const { blocked, remainingSeconds } = useRetryCountdown(open && !disabledByPolicy ? rateError : null);
  const blockedSubmit = !canCreateTask || busy || blocked || disabledByPolicy;

  useEffect(() => {
    if (rateError) quotaErrorRef.current?.focus();
  }, [rateError]);

  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opening) return;
    setTaskId('');
    setModuleName('');
    setFrozenStatement('');
    setPriority('10');
    setImportsRaw('Mathlib');
    setAllowedImportsRaw('');
    setTagsRaw('');
    setOwnerPlanner(!isAdmin && memberId ? memberId : '');
    setCoPlannersRaw('');
    setDispatchEnabled(true);
    setBusy(false);
    setError('');
    setRateError(null);
  }, [open, isAdmin, memberId, authEpoch]);

  useUnsavedDraftGuard(
    open && Boolean(taskId.trim() || moduleName.trim() || frozenStatement.trim()),
  );

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (blockedSubmit) return;
    const mod = moduleName.trim();
    const stmt = frozenStatement.trim();
    if (!mod) {
      setError('请填写模块名（module_name）');
      return;
    }
    if (!stmt) {
      setError('请填写冻结根命题（frozen_statement）');
      return;
    }
    const prioNum = Number(priority);
    if (!Number.isInteger(prioNum) || prioNum < 1 || prioNum > 100) {
      setError('优先级须为 1 到 100 的整数');
      return;
    }

    const body: CreateTaskBody = {
      module_name: mod,
      frozen_statement: stmt,
      priority: prioNum,
      dispatch_enabled: dispatchEnabled,
    };
    const trimmedId = taskId.trim();
    if (trimmedId) body.task_id = trimmedId;
    const imports = parseListInput(importsRaw);
    if (imports.length) body.imports = imports;
    const allowedImports = parseListInput(allowedImportsRaw);
    if (allowedImports.length) body.allowed_imports = allowedImports;
    const tags = parseListInput(tagsRaw);
    if (tags.length) body.tags = tags;
    const owner = ownerPlanner.trim();
    if (owner) body.owner_planner = owner;
    const coPlanners = parseListInput(coPlannersRaw);
    if (coPlanners.length) body.co_planners = coPlanners;

    setBusy(true);
    setError('');
    setRateError(null);
    try {
      const created = await commands.createTask(client, body);
      toast.show(`任务 ${created.task_id} 已创建`, { tone: 'success' });
      onCreated(created);
      onClose();
    } catch (caught) {
      if (caught instanceof ApiError && caught.rateLimited && caught.message === 'PLANNER_TASK_RATE_LIMITED') {
        setRateError(caught);
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title="创建证明任务"
      size="lg"
      initialFocusRef={firstRef}
      footer={
        <>
          <button type="button" className="button button-small button-quiet" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            form="wb-create-task-form"
            className="button button-small button-primary"
            disabled={blockedSubmit}
          >
            {busy ? '正在创建…' : '创建任务'}
          </button>
        </>
      }
    >
      <form id="wb-create-task-form" className="form-grid" onSubmit={(event) => void submit(event)}>
        {!canCreateTask ? (
          <p className="field-error field-wide" role="alert">
            建题权限已变更，暂时无法提交。草稿保留在此窗口，关闭前请复制保存。
          </p>
        ) : rateError || (plannerFlow && (isAdmin || memberId)) ? (
          <div className="cluster field-wide">
            {rateError ? (
              <div className="field-error" ref={quotaErrorRef} tabIndex={-1}>
                <span role="alert">
                  {disabledByPolicy ? '当前建题上限为 0，请申请恢复配额。' : '本次建题未成功，已达每小时配额。'}
                </span>
                {blocked && <span role="timer">还需等待 {remainingSeconds} 秒。</span>}
              </div>
            ) : (
              <span role="status">
                {isAdmin ? '管理员不受每小时建题配额限制。'
                  : disabledByPolicy ? '当前建题上限为 0，暂时无法建题。'
                  : quota.data ? `过去一小时已建 ${quota.data.used_in_last_hour} / ${quota.data.hourly_task_limit} 题，剩余 ${quota.data.remaining_this_hour} 题。`
                  : quota.error ? '暂时无法读取建题配额，请以提交结果为准。' : '正在读取建题配额…'}
              </span>
            )}
            {plannerFlow && (rateError || quota.data?.remaining_this_hour === 0) && <QuotaRequestLink />}
            {plannerFlow && memberId && !isAdmin && !blocked && (
              <button type="button" className="button button-small button-quiet" disabled={quota.loading}
                onClick={() => { setRateError(null); quota.refresh(); }}>
                刷新配额
              </button>
            )}
          </div>
        ) : null}
        <p className="hint field-wide">这里只创建独立的 Lean 证明任务。拆分已有目标请在原题内使用 decompose_node，保留父子关系和合并证明。</p>
        <div className="field">
          <label className="field-label" htmlFor="wb-create-module">
            模块名 / 标题 *
          </label>
          <input
            ref={firstRef}
            id="wb-create-module"
            className="input wb-mono-input"
            placeholder="例如 Conjectures.Goldbach.CaseA"
            required
            aria-invalid={error.includes('模块名') || undefined}
            aria-describedby={error.includes('模块名') ? 'wb-create-error' : undefined}
            value={moduleName}
            onChange={(event) => setModuleName(event.target.value)}
          />
          <span className="field-hint">对应 `module_name`，须为合法 Lean 模块路径。</span>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-create-id">
            任务 ID（可选）
          </label>
          <input
            id="wb-create-id"
            className="input wb-mono-input"
            placeholder="留空由 Host 自动分配"
            value={taskId}
            onChange={(event) => setTaskId(event.target.value)}
          />
        </div>

        <div className="field field-wide">
          <label className="field-label" htmlFor="wb-create-statement">
            冻结根命题（frozen_statement）*
          </label>
          <textarea
            id="wb-create-statement"
            className="textarea wb-code-input"
            rows={4}
            placeholder="例如 ∀ n : ℕ, 2 ≤ n → ∃ p : ℕ, Nat.Prime p ∧ p ∣ n"
            required
            aria-invalid={error.includes('冻结根命题') || undefined}
            aria-describedby={error.includes('冻结根命题') ? 'wb-create-error' : undefined}
            value={frozenStatement}
            onChange={(event) => setFrozenStatement(event.target.value)}
          />
          <span className="field-hint">创建后根命题将被冻结，不可更改。</span>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-create-imports">
            默认导入（imports）
          </label>
          <input
            id="wb-create-imports"
            className="input wb-mono-input"
            placeholder="Mathlib, Mathlib.Data.Nat.Prime.Basic"
            value={importsRaw}
            onChange={(event) => setImportsRaw(event.target.value)}
          />
          <span className="field-hint">逗号或换行分隔；共享依赖请通过 imports 引入（服务端不接受非空 shared_prelude）。</span>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-create-allowed-imports">
            允许导入白名单（allowed_imports）
          </label>
          <input
            id="wb-create-allowed-imports"
            className="input wb-mono-input"
            placeholder="Mathlib, ProofMesh.Goldbach"
            value={allowedImportsRaw}
            onChange={(event) => setAllowedImportsRaw(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-create-priority">
            优先级（1–100）
          </label>
          <input
            id="wb-create-priority"
            type="number"
            min={1}
            max={100}
            step={1}
            className="input"
            aria-invalid={error.includes('优先级') || undefined}
            aria-describedby={error.includes('优先级') ? 'wb-create-error' : undefined}
            value={priority}
            onChange={(event) => setPriority(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-create-tags">
            标签（tags）
          </label>
          <input
            id="wb-create-tags"
            className="input"
            placeholder="goldbach, priority"
            value={tagsRaw}
            onChange={(event) => setTagsRaw(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-create-owner">
            负责 Planner（可选）
          </label>
          <input
            id="wb-create-owner"
            className="input"
            placeholder="成员 ID"
            value={ownerPlanner}
            onChange={(event) => setOwnerPlanner(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-create-coplanners">
            协作 Planner（可选）
          </label>
          <input
            id="wb-create-coplanners"
            className="input"
            placeholder="逗号分隔成员 ID"
            value={coPlannersRaw}
            onChange={(event) => setCoPlannersRaw(event.target.value)}
          />
        </div>

        <div className="field field-wide">
          <label className="checkbox-row">
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={dispatchEnabled}
              onChange={(event) => setDispatchEnabled(event.target.checked)}
            />
            <span>创建后立即开启任务派发（dispatch_enabled）</span>
          </label>
        </div>

        {error && canCreateTask ? (
          <p id="wb-create-error" className="field-error field-wide" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function QuotaRequestLink() {
  // Open separately so the unsent Lean statement stays in the modal.
  return (
    <Link className="button button-small" to="/account?tab=feedback&category=quota_increase" target="_blank" rel="noopener">
      前往反馈通道申请提额
    </Link>
  );
}
