import { useRef, useState } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import { Badge } from '@/components/ui';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { useSession } from '@/core/session';
import {
  QUOTA_KEY, isQuotaSetting, previewQuota, sameQuota, toDraft,
  type LeaseQuota, type QuotaDraft, type QuotaSetting,
} from './leaseQuota';

const FIELDS = [
  { key: 'coefficient', label: '积分系数', min: 0, step: 0.000001 },
  { key: 'base', label: '基础名额', min: 1, step: 1 },
  { key: 'cap', label: '封顶名额', min: 1, step: 1 },
  { key: 'sample', label: '示例积分', min: 0, step: 0.01 },
] as const;

interface Props {
  entry: QuotaSetting;
  onConflict: () => void;
}

function describe({ coefficient, base, cap }: LeaseQuota) {
  return `积分系数 ${coefficient} · 基础名额 ${base} · 封顶名额 ${cap}`;
}

export function LeaseQuotaCard({ entry, onConflict }: Props) {
  const { client } = useSession();
  const [readback, setReadback] = useState<QuotaSetting | null>(null);
  // A tab visibility refresh started before a save can resolve after its readback.
  const current = readback && readback.version > entry.version ? readback : entry;
  const latestVersion = useRef(current.version);
  latestVersion.current = current.version;

  const [edit, setEdit] = useState<{ base: QuotaSetting; draft: QuotaDraft } | null>(null);
  const [sample, setSample] = useState('100');
  const [busy, setBusy] = useState<'saving' | 'reloading' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<number | null>(null);
  // A successful POST or 409 can precede the corresponding GET on another Host.
  // Never discard the local draft using a response older than that write.
  const minimumVersion = useRef(0);
  const [mustReload, setMustReload] = useState(false);
  useUnsavedDraftGuard(edit !== null);

  const base = edit?.base ?? current;
  const draft = edit?.draft ?? toDraft(current.value);
  const changed = base.version !== current.version || !sameQuota(base.value, current.value);
  const { errors, result } = previewQuota(draft, sample);
  const blocked = Boolean(busy) || changed || mustReload;

  async function readCurrent() {
    const settings = await reads.adminSettings(client);
    const next = settings?.[QUOTA_KEY];
    if (!isQuotaSetting(next) || next.version < Math.max(latestVersion.current, minimumVersion.current)) {
      throw new Error('配额格式异常或版本过旧。');
    }
    setReadback(next);
    return next;
  }

  async function reload() {
    if (busy) return;
    setBusy('reloading');
    try {
      await readCurrent();
      setMustReload(false);
      setEdit(null);
      setError(null);
      setConfirmed(null);
    } catch (err) {
      setError(`重新加载失败，已保留草稿。${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function save(value: LeaseQuota | null) {
    if (blocked) return;
    setBusy('saving');
    setError(null);
    setConfirmed(null);
    // A reset must also keep its CAS base until the readback confirms the write.
    setEdit({ base, draft });
    let posted = false;
    try {
      const ack = await commands.updateSetting(client, { key: QUOTA_KEY, expected: base.version, value });
      posted = true;
      minimumVersion.current = base.version + 1;
      setMustReload(true);
      const next = await readCurrent();
      if (next.version > base.version + 1) {
        setError(`保存后配额又被更新，当前生效版本为 v${next.version}。请核对生效值。`);
      } else if (
        !isQuotaSetting(ack) || ack.version !== base.version + 1 || next.version !== ack.version ||
        !sameQuota(ack.value, value ?? base.startup) || !sameQuota(next.value, ack.value) ||
        !sameQuota(ack.startup, next.startup) ||
        next.overridden !== (value !== null) || ack.overridden !== next.overridden
      ) {
        setError('回读结果与保存请求不一致，无法确认生效。请重新加载。');
      } else {
        setEdit(null);
        setConfirmed(next.version);
        setMustReload(false);
      }
    } catch (err) {
      if (posted) {
        setError(`保存后回读失败，无法确认生效。请重新加载。${errorMessage(err)}`);
      } else if (err instanceof ApiError && err.status === 409) {
        setError('配额已被其他管理员更新（409 冲突），请核对生效值。');
        minimumVersion.current = base.version + 1;
        setMustReload(true);
        onConflict();
      } else {
        // A denied or ambiguous write must be reconciled before another POST.
        setMustReload(true);
        setError(`保存配额失败。${errorMessage(err)}`);
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="admin-setting-card admin-lease-quota" data-setting-key={QUOTA_KEY} aria-labelledby="quota-title">
      <div className="admin-setting-head">
        <h3 id="quota-title" className="admin-setting-title">活跃租约配额</h3>
        <div className="cluster">
          <Badge tone="pit">实验</Badge>
          <Badge tone="muted">v{current.version}</Badge>
          {current.overridden ? <Badge tone="skin">已覆盖</Badge> : null}
        </div>
      </div>
      <p className="field-hint">
        同一成员的多个 Agent 共用名额，非实例 Planner/Admin 使用独立上限。下调不回收租约，已受理的认领和保留子节点请求可按原上限完成。<br />
        按贡献榜 total_score（两位小数）的快照计算。积分和其他服务器的配置可能稍后刷新。示例积分只用于预览。<br />
        活跃租约上限 = min(向下取整(成员积分 × 积分系数) + 基础名额, 封顶名额)
      </p>
      <div className="admin-setting-meta">
        <span>当前生效 · {describe(current.value)}</span>
        {current.overridden && <span>启动值 · {describe(current.startup)}</span>}
      </div>
      <form className="admin-setting-form" noValidate onSubmit={(event) => {
        event.preventDefault();
        if (result) void save(result.value);
      }}>
        <div className="form-grid">
          {FIELDS.map(({ key, label, min, step }) => (
            <div className="field" key={key}>
              <label className="field-label" htmlFor={`quota-${key}`}>{label}</label>
              <input
                id={`quota-${key}`} className="input" type="number" required
                min={min} max={key === 'sample' ? 1_000_000_000_000 : 1_000_000} step={step}
                inputMode={step < 1 ? 'decimal' : 'numeric'} disabled={Boolean(busy)}
                aria-invalid={Boolean(errors[key])} aria-describedby={errors[key] ? `quota-error-${key}` : undefined}
                value={key === 'sample' ? sample : draft[key]}
                onChange={(event) => {
                  const value = event.target.value;
                  if (key === 'sample') setSample(value);
                  else setEdit({ base, draft: { ...draft, [key]: value } });
                }}
              />
              {errors[key] && <span className="field-error" id={`quota-error-${key}`} role="alert">{errors[key]}</span>}
            </div>
          ))}
        </div>
        <output className="admin-callout" aria-label="配额预览" aria-live="polite">
          {result ? (
            <>
              <span>封顶前 {String(result.uncapped)} 个</span>
              <span>封顶名额 {result.value.cap} 个</span>
              <strong>最终可持有 {result.limit} 个</strong>
            </>
          ) : '请检查输入后查看预览。'}
        </output>
        {error || changed ? (
          <div className="admin-conflict" role="alert">
            {error && <span>{error}</span>}
            {changed && <span>草稿基于 v{base.version}，当前为 v{current.version}。重新应用后仍需保存。</span>}
            <span>重新加载成功后会放弃草稿。</span>
            <button type="button" className="button button-small button-quiet" disabled={Boolean(busy)} onClick={() => void reload()}>
              重新加载生效值
            </button>
            {changed && current.version >= minimumVersion.current && (
              <button type="button" className="button button-small button-quiet" disabled={Boolean(busy)} onClick={() => {
                setEdit({ base: current, draft });
                setMustReload(false);
                setError(null);
              }}>
                重新应用草稿
              </button>
            )}
          </div>
        ) : null}
        <div className="cluster">
          <button type="submit" className="button button-primary button-small" disabled={blocked || !result}>
            {busy === 'saving' ? '保存并回读中…' : '保存配额'}
          </button>
          <button type="button" className="button button-small button-quiet"
            disabled={blocked || !current.overridden} onClick={() => void save(null)}>
            恢复启动值
          </button>
          {!edit && confirmed === current.version && <span role="status">活跃租约配额已保存并回读（v{confirmed}）。</span>}
        </div>
      </form>
    </article>
  );
}
