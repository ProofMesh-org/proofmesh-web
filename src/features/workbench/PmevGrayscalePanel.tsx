/* PMEV grayscale channel switcher, real-time quota meters, and multi-file `.lean` package editor. */

import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import type { StructuredVerificationErrorInfo } from '@/api/client';
import type { VerificationModuleRole, VerifierChannel } from '@/api/types';
import { Badge } from '@/components/ui';
import {
  DEFAULT_SINGLE_FILE_MAX_BYTES,
  PMEV_DEFINITIONS_BUDGET_MAX_BYTES,
  PMEV_MULTIFILE_MAX_MODULES,
  PMEV_MULTIFILE_SINGLE_MODULE_MAX_BYTES,
  PMEV_MULTIFILE_TOTAL_MAX_BYTES,
  PMEV_SINGLE_FILE_HIGH_MEM_BYTES,
  PMEV_SINGLE_FILE_MAX_BYTES,
  formatQuotaBytes,
  inferLeanModuleRole,
  normalizeLeanModuleName,
  utf8ByteLength,
  validateSingleFileBytes,
  type EditableModuleItem,
  type MultifileQuotaSummary,
  type PmevInputMode,
} from './pmevGrayscale';

export interface VerifierChannelBarProps {
  channel: VerifierChannel;
  pmevMode: PmevInputMode;
  singleFileBytes: number;
  disabled?: boolean;
  onChannelChange: (channel: VerifierChannel) => void;
  onPmevModeChange: (mode: PmevInputMode) => void;
}

export function VerifierChannelBar({
  channel,
  pmevMode,
  singleFileBytes,
  disabled,
  onChannelChange,
  onPmevModeChange,
}: VerifierChannelBarProps) {
  const defaultOverLimit = channel === 'default' && singleFileBytes > DEFAULT_SINGLE_FILE_MAX_BYTES;
  const pmevSingleOverLimit =
    channel === 'pmev' && pmevMode === 'single' && singleFileBytes > PMEV_SINGLE_FILE_MAX_BYTES;
  const pmevSingleHighMem =
    channel === 'pmev'
    && pmevMode === 'single'
    && singleFileBytes > PMEV_SINGLE_FILE_HIGH_MEM_BYTES
    && singleFileBytes <= PMEV_SINGLE_FILE_MAX_BYTES;
  const singlePct = Math.min(100, Math.round((singleFileBytes / PMEV_SINGLE_FILE_MAX_BYTES) * 100));

  return (
    <div className="wb-subcard wb-pmev-channel-box stack" data-gap="sm">
      <div className="wb-pmev-channel-head">
        <div className="stack" data-gap="xs">
          <span className="field-label">验证通道模式</span>
          <span className="field-hint">
            {channel === 'default'
              ? `标准单文件通道（默认，上限 2.0 MiB · 当前源码 ${formatQuotaBytes(singleFileBytes)}）`
              : '🧪 PMEV 灰测通道：支持最高 8.0 MiB 大单文件或最高 16.0 MiB / 64 模块多文件 .lean 包'}
          </span>
        </div>

        <div className="wb-pills" role="group" aria-label="验证通道选择">
          <button
            type="button"
            className="wb-pill"
            aria-pressed={channel === 'default'}
            disabled={disabled}
            onClick={() => onChannelChange('default')}
          >
            <span>标准单文件通道（默认，≤ 2 MiB）</span>
          </button>
          <button
            type="button"
            className="wb-pill"
            aria-pressed={channel === 'pmev'}
            disabled={disabled}
            onClick={() => onChannelChange('pmev')}
          >
            <span>🧪 PMEV 灰测通道</span>
          </button>
        </div>
      </div>

      {defaultOverLimit ? (
        <div className="wb-callout wb-callout-warn" role="alert">
          <strong>超过标准单文件通道 2.0 MiB 上限</strong>
          <p>{validateSingleFileBytes('default', singleFileBytes, 0)}</p>
        </div>
      ) : null}

      {channel === 'pmev' ? (
        <div className="stack" data-gap="sm">
          <div className="wb-pmev-submode-row">
            <div className="wb-pills" role="group" aria-label="PMEV 灰测提交模式">
              <button
                type="button"
                className="wb-pill"
                aria-pressed={pmevMode === 'single'}
                disabled={disabled}
                onClick={() => onPmevModeChange('single')}
              >
                <span>单文件大代码模式（最高 8 MiB）</span>
              </button>
              <button
                type="button"
                className="wb-pill"
                aria-pressed={pmevMode === 'multifile'}
                disabled={disabled}
                onClick={() => onPmevModeChange('multifile')}
              >
                <span>多文件模块包模式（≤ 16 MiB / 64 模块）</span>
              </button>
            </div>
            <span className="field-hint">
              在途限流：单成员大单 1 单 · 全站多文件 DAG 3 单
            </span>
          </div>

          {pmevMode === 'single' ? (
            <div
              className="wb-pmev-meters wb-pmev-meters-single"
              role="region"
              aria-label="PMEV 单文件配额仪表"
            >
              <div
                className="wb-pmev-meter"
                data-status={pmevSingleOverLimit ? 'over' : pmevSingleHighMem ? 'warn' : 'ok'}
              >
                <div className="wb-pmev-meter-top">
                  <span>单文件源码体积</span>
                  <span className="wb-mono">
                    {formatQuotaBytes(singleFileBytes)} / 8.0 MiB
                  </span>
                </div>
                <div
                  className="wb-progress-track"
                  role="progressbar"
                  aria-label="单文件源码体积配额"
                  aria-valuenow={singlePct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <span className="wb-progress-fill wb-pmev-meter-fill" style={{ width: `${singlePct}%` }} />
                </div>
              </div>

              {pmevSingleHighMem ? (
                <p className="wb-pmev-soft-hint" role="status">
                  当前单文件源码已超过 2.0 MiB（{formatQuotaBytes(singleFileBytes)}），PMEV 调度器将仅派发至可用内存 ≥ 16 GiB 的高配边缘节点，并占用单成员 1 单大作业在途配额。
                </p>
              ) : null}

              {pmevSingleOverLimit ? (
                <div className="wb-callout wb-callout-warn" role="alert">
                  <strong>超过 PMEV 单文件 8.0 MiB 上限</strong>
                  <p>{validateSingleFileBytes('pmev', singleFileBytes, 0)}</p>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface PmevMultifileEditorProps {
  modules: EditableModuleItem[];
  activeModuleId: string;
  quota: MultifileQuotaSummary;
  disabled?: boolean;
  onSelectModule: (id: string) => void;
  onAddModule: () => void;
  onRemoveModule: (id: string) => void;
  onResetModules: () => void;
  onUpdateModule: (id: string, updater: (current: EditableModuleItem) => EditableModuleItem) => void;
  onSetRootModule: (id: string, isRoot: boolean) => void;
  onImportFiles: (files: File[]) => void;
}

function pctOf(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0;
  return Math.min(100, Math.round((value / max) * 100));
}

export function PmevMultifileEditor({
  modules,
  activeModuleId,
  quota,
  disabled,
  onSelectModule,
  onAddModule,
  onRemoveModule,
  onResetModules,
  onUpdateModule,
  onSetRootModule,
  onImportFiles,
}: PmevMultifileEditorProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const activeModule = modules.find((mod) => mod.id === activeModuleId) ?? modules[0] ?? null;

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (selected.length > 0) {
      onImportFiles(selected);
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!disabled) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    if (dropped.length > 0) {
      onImportFiles(dropped);
    }
  };

  const softSplitNames = quota.softSplitModules
    .slice(0, 4)
    .map((mod) => `${mod.moduleName.trim() || normalizeLeanModuleName(mod.path) || '未命名'}（${formatQuotaBytes(mod.byteLength)}）`)
    .join('、');
  const softSplitMore =
    quota.softSplitModules.length > 4 ? ` 等 ${quota.softSplitModules.length} 个模块` : '';

  return (
    <div className="stack" data-gap="sm">
      {/* Real-time 4-metric quota gauge bar */}
      <div className="wb-subcard stack" data-gap="sm" role="region" aria-label="PMEV 体积与配额仪表">
        <div className="wb-pmev-meters">
          <div className="wb-pmev-meter" data-status={quota.overModuleCount ? 'over' : 'ok'}>
            <div className="wb-pmev-meter-top">
              <span>模块数</span>
              <span className="wb-mono">
                {quota.moduleCount} / {PMEV_MULTIFILE_MAX_MODULES}
              </span>
            </div>
            <div
              className="wb-progress-track"
              role="progressbar"
              aria-label="模块数配额"
              aria-valuenow={pctOf(quota.moduleCount, PMEV_MULTIFILE_MAX_MODULES)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                className="wb-progress-fill wb-pmev-meter-fill"
                style={{ width: `${pctOf(quota.moduleCount, PMEV_MULTIFILE_MAX_MODULES)}%` }}
              />
            </div>
          </div>

          <div className="wb-pmev-meter" data-status={quota.overDefinitionsBudget ? 'over' : 'ok'}>
            <div className="wb-pmev-meter-top">
              <span>定义模块体积预算</span>
              <span className="wb-mono">
                {formatQuotaBytes(quota.definitionsBytes)} / 2.0 MiB
              </span>
            </div>
            <div
              className="wb-progress-track"
              role="progressbar"
              aria-label="定义模块体积预算配额"
              aria-valuenow={pctOf(quota.definitionsBytes, PMEV_DEFINITIONS_BUDGET_MAX_BYTES)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                className="wb-progress-fill wb-pmev-meter-fill"
                style={{ width: `${pctOf(quota.definitionsBytes, PMEV_DEFINITIONS_BUDGET_MAX_BYTES)}%` }}
              />
            </div>
          </div>

          <div
            className="wb-pmev-meter"
            data-status={
              quota.overSingleModuleMax ? 'over' : quota.softSplitModules.length > 0 ? 'warn' : 'ok'
            }
          >
            <div className="wb-pmev-meter-top">
              <span>单模块最大体积</span>
              <span className="wb-mono">
                {formatQuotaBytes(quota.maxModuleBytes)} / 4.0 MiB
              </span>
            </div>
            <div
              className="wb-progress-track"
              role="progressbar"
              aria-label="单模块最大体积配额"
              aria-valuenow={pctOf(quota.maxModuleBytes, PMEV_MULTIFILE_SINGLE_MODULE_MAX_BYTES)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                className="wb-progress-fill wb-pmev-meter-fill"
                style={{ width: `${pctOf(quota.maxModuleBytes, PMEV_MULTIFILE_SINGLE_MODULE_MAX_BYTES)}%` }}
              />
            </div>
          </div>

          <div className="wb-pmev-meter" data-status={quota.overTotalMax ? 'over' : 'ok'}>
            <div className="wb-pmev-meter-top">
              <span>总源码体积</span>
              <span className="wb-mono">
                {formatQuotaBytes(quota.totalBytes)} / 16.0 MiB
              </span>
            </div>
            <div
              className="wb-progress-track"
              role="progressbar"
              aria-label="总源码体积配额"
              aria-valuenow={pctOf(quota.totalBytes, PMEV_MULTIFILE_TOTAL_MAX_BYTES)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                className="wb-progress-fill wb-pmev-meter-fill"
                style={{ width: `${pctOf(quota.totalBytes, PMEV_MULTIFILE_TOTAL_MAX_BYTES)}%` }}
              />
            </div>
          </div>
        </div>

        {quota.softSplitModules.length > 0 && !quota.overSingleModuleMax ? (
          <p className="wb-pmev-soft-hint" role="status">
            温和拆分建议：{softSplitNames}{softSplitMore} 已超过 512 KiB（单模块硬上限 ≤ 4.0 MiB，当前不阻断提交），建议按引理适度拆分以提升 PMEV DAG 并行编译效率。
          </p>
        ) : null}

        {quota.quotaViolations.length > 0 ? (
          <div className="wb-callout wb-callout-warn" role="alert">
            <strong>PMEV 多文件配额超限（已拦截提交）</strong>
            <ul className="wb-pmev-violation-list">
              {quota.quotaViolations.map((violation) => (
                <li key={violation}>{violation}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {/* Batch file picker / drag-and-drop dropzone */}
      <div
        className="wb-pmev-dropzone"
        data-dragging={dragging ? 'true' : undefined}
        aria-label="多文件 .lean 导入区"
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          id="wb-pmev-lean-files"
          type="file"
          multiple
          accept=".lean"
          disabled={disabled}
          className="sr-only"
          aria-label="批量选择 .lean 文件"
          onChange={handleFileInput}
        />
        <div className="cluster" style={{ justifyContent: 'space-between', width: '100%' }}>
          <div className="stack" data-gap="xs">
            <strong>批量上传或拖拽 .lean 模块文件</strong>
            <span className="field-hint">
              自动按文件路径规范化 <code className="wb-mono">module_name</code>、识别定义/证明模块角色；Host 将自动剥离模块顶部的 <code className="wb-mono">import</code> 并对齐当前节点冻结命题。
            </span>
          </div>
          <div className="cluster">
            <button
              type="button"
              className="button button-small"
              disabled={disabled}
              onClick={() => fileInputRef.current?.click()}
            >
              选择 .lean 文件
            </button>
            <button
              type="button"
              className="button button-small button-quiet"
              disabled={disabled}
              onClick={onAddModule}
            >
              + 新增模块
            </button>
            {modules.length > 1 || (modules[0] && modules[0].code.trim().length > 0) ? (
              <button
                type="button"
                className="button button-small button-quiet"
                disabled={disabled}
                onClick={onResetModules}
              >
                重置模块包
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {/* Module Tabs */}
      <div className="wb-pmev-tabs" role="tablist" aria-label="多文件模块列表">
        {modules.map((mod, idx) => {
          const selected = activeModule?.id === mod.id;
          const displayName = mod.moduleName.trim() || normalizeLeanModuleName(mod.path) || `模块 ${idx + 1}`;
          return (
            <button
              key={mod.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className="wb-pmev-tab"
              data-role={mod.role}
              data-root={mod.isRoot ? 'true' : undefined}
              onClick={() => onSelectModule(mod.id)}
            >
              {mod.isRoot ? <span className="wb-pmev-root-star" title="根模块 (is_root)">★</span> : null}
              <span className="wb-mono">{displayName}</span>
              <span className="wb-pmev-tab-meta">
                {mod.role === 'definitions' ? '定义' : '证明'} · {formatQuotaBytes(mod.byteLength)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Active Module Editor */}
      {activeModule ? (
        <div className="wb-subcard stack" data-gap="sm" role="region" aria-label="当前模块编辑区">
          <div className="cluster" style={{ justifyContent: 'space-between' }}>
            <div className="cluster" style={{ gap: 8 }}>
              <Badge tone={activeModule.role === 'definitions' ? 'flesh' : 'skin'}>
                {activeModule.role === 'definitions' ? '定义模块 (definitions)' : '证明模块 (proof)'}
              </Badge>
              {activeModule.isRoot ? <Badge tone="skin">★ 根模块 (is_root)</Badge> : null}
              <span className="wb-mono hint">
                {formatQuotaBytes(activeModule.byteLength)} / 4.0 MiB
              </span>
            </div>

            <div className="cluster" style={{ gap: 10 }}>
              <label className="checkbox-row" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={activeModule.isRoot}
                  disabled={disabled}
                  onChange={(event) => onSetRootModule(activeModule.id, event.target.checked)}
                />
                <span>设为根模块（is_root）</span>
              </label>
              <button
                type="button"
                className="button button-small button-quiet"
                disabled={disabled}
                onClick={() => onRemoveModule(activeModule.id)}
              >
                {modules.length > 1 ? '删除此模块' : '清空此模块'}
              </button>
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="wb-pmev-mod-name">
                模块名（module_name）*
              </label>
              <input
                id="wb-pmev-mod-name"
                className="input wb-mono-input"
                disabled={disabled}
                placeholder="例如 GrayWork.Root"
                value={activeModule.moduleName}
                onChange={(event) => {
                  const nextName = event.target.value;
                  onUpdateModule(activeModule.id, (cur) => {
                    const prevTrimmed = cur.moduleName.trim();
                    const prevDerived = normalizeLeanModuleName(cur.path);
                    const shouldSyncPath = !cur.path.trim() || prevDerived === prevTrimmed;
                    const trimmedNext = nextName.trim();
                    return {
                      ...cur,
                      moduleName: nextName,
                      path: shouldSyncPath
                        ? (trimmedNext ? `${trimmedNext.replace(/\./g, '/')}.lean` : '')
                        : cur.path,
                      isStarterUntouched: false,
                    };
                  });
                }}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-pmev-mod-path">
                文件路径（path，可选）
              </label>
              <input
                id="wb-pmev-mod-path"
                className="input wb-mono-input"
                disabled={disabled}
                placeholder="例如 GrayWork/Root.lean"
                value={activeModule.path}
                onChange={(event) => {
                  const nextPath = event.target.value;
                  onUpdateModule(activeModule.id, (cur) => {
                    const prevDerived = normalizeLeanModuleName(cur.path);
                    const shouldSyncName = !cur.moduleName.trim() || cur.moduleName.trim() === prevDerived;
                    const derived = normalizeLeanModuleName(nextPath);
                    return {
                      ...cur,
                      path: nextPath,
                      moduleName: shouldSyncName && derived ? derived : cur.moduleName,
                      isStarterUntouched: false,
                    };
                  });
                }}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-pmev-mod-role">
                模块角色（role）
              </label>
              <select
                id="wb-pmev-mod-role"
                className="select"
                disabled={disabled}
                value={activeModule.role}
                onChange={(event) => {
                  const nextRole = event.target.value as VerificationModuleRole;
                  onUpdateModule(activeModule.id, (cur) => ({
                    ...cur,
                    role: nextRole,
                    roleManual: true,
                    isStarterUntouched: false,
                  }));
                }}
              >
                <option value="proof">证明模块（proof · 不占定义预算）</option>
                <option value="definitions">定义模块（definitions · 计入 2.0 MiB 定义预算）</option>
              </select>
            </div>
          </div>

          <details className="wb-disclosure">
            <summary>可选清单字段（imports / deps / signatures，留空由 Host 自动推导）</summary>
            <div className="stack" data-gap="sm" style={{ marginTop: 8 }}>
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wb-pmev-mod-imports">
                    外部库导入（imports）
                  </label>
                  <input
                    id="wb-pmev-mod-imports"
                    className="input wb-mono-input"
                    disabled={disabled}
                    placeholder="例如 Mathlib, Init"
                    value={activeModule.importsRaw}
                    onChange={(event) => {
                      const val = event.target.value;
                      onUpdateModule(activeModule.id, (cur) => ({
                        ...cur,
                        importsRaw: val,
                        isStarterUntouched: false,
                      }));
                    }}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wb-pmev-mod-deps">
                    包内模块依赖（deps）
                  </label>
                  <input
                    id="wb-pmev-mod-deps"
                    className="input wb-mono-input"
                    disabled={disabled}
                    placeholder="例如 GrayWork.Defs, GrayWork.LemmaA"
                    value={activeModule.depsRaw}
                    onChange={(event) => {
                      const val = event.target.value;
                      onUpdateModule(activeModule.id, (cur) => ({
                        ...cur,
                        depsRaw: val,
                        isStarterUntouched: false,
                      }));
                    }}
                  />
                </div>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="wb-pmev-mod-signatures">
                  导出定理声明头（signatures，每行一条）
                </label>
                <textarea
                  id="wb-pmev-mod-signatures"
                  className="textarea wb-code-input"
                  rows={2}
                  disabled={disabled}
                  placeholder="theorem GrayWork.LemmaA.ok : myConst = 42"
                  value={activeModule.signaturesRaw}
                  onChange={(event) => {
                    const val = event.target.value;
                    onUpdateModule(activeModule.id, (cur) => ({
                      ...cur,
                      signaturesRaw: val,
                      role: cur.roleManual ? cur.role : inferLeanModuleRole(cur.code, Boolean(val.trim())),
                      isStarterUntouched: false,
                    }));
                  }}
                />
              </div>
            </div>
          </details>

          <div className="field">
            <label className="field-label" htmlFor="wb-pmev-mod-code">
              模块 Lean 源码（code）*
            </label>
            <textarea
              id="wb-pmev-mod-code"
              className="textarea wb-code-input"
              rows={8}
              disabled={disabled}
              placeholder={
                activeModule.role === 'definitions'
                  ? 'def myConst : Nat := 42'
                  : 'theorem GrayWork.Root.main : myConst + 0 = 42 := by\n  rfl'
              }
              value={activeModule.code}
              onChange={(event) => {
                const nextCode = event.target.value;
                const nextBytes = utf8ByteLength(nextCode);
                onUpdateModule(activeModule.id, (cur) => ({
                  ...cur,
                  code: nextCode,
                  byteLength: nextBytes,
                  role: cur.roleManual
                    ? cur.role
                    : inferLeanModuleRole(nextCode, Boolean(cur.signaturesRaw.trim())),
                  isStarterUntouched: false,
                }));
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function StructuredVerificationErrorAlert({
  info,
  fallbackError,
}: {
  info?: StructuredVerificationErrorInfo | null;
  fallbackError?: string;
}) {
  if (info) {
    return (
      <div className="wb-callout wb-callout-warn" role="alert">
        <div className="cluster" style={{ justifyContent: 'space-between', gap: 8 }}>
          <strong>{info.title}</strong>
          <Badge tone="pit">{info.badge}</Badge>
        </div>
        <p>{info.guidance}</p>
        {info.detail ? <p className="wb-mono hint">{info.detail}</p> : null}
      </div>
    );
  }
  if (fallbackError) {
    return (
      <p className="field-error" role="alert">
        {fallbackError}
      </p>
    );
  }
  return null;
}
