import { useEffect, useRef, useMemo, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type { AdminModelTier } from '@/api/types';
import { Badge, useConfirm, useToast } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';

const TIERS = ['S', 'A', 'B', 'C', 'U'];
const unavailable = (error: unknown) =>
  error instanceof ApiError && (error.status === 404 || error.status === 405);

export function ModelTiersTab() {
  const { client, authEpoch } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const catalog = useQuery({
    key: `admin-models:${authEpoch}`,
    fetcher: (signal) => reads.adminModelTiers(client, signal),
  });
  const models = catalog.data?.models ?? [];
  const unsupported = unavailable(catalog.error);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [modelId, setModelId] = useState('');
  const [tier, setTier] = useState('B');
  const [aliases, setAliases] = useState('');
  const [editing, setEditing] = useState<AdminModelTier | null>(null);
  const stale = editing && models.find((model) => model.model_id === editing.model_id)?.version !== editing.version;
  const locked = busy || catalog.loading || !!catalog.error;
  const channel = useRef<BroadcastChannel | null>(null);
  const { refresh } = catalog;
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const updates = new BroadcastChannel('proofmesh-model-tiers');
    channel.current = updates;
    updates.onmessage = refresh;
    return () => {
      channel.current = null;
      updates.close();
    };
  }, [refresh]);

  const writeFailed = (caught: unknown) => {
    setError(errorMessage(caught));
    if (caught instanceof ApiError && caught.status === 409) refresh();
  };

  const afterWrite = () => {
    client.clearReadCache();
    refresh();
    if (typeof BroadcastChannel === 'undefined') return;
    // Switching tabs can close the listener while the write is in flight.
    const listener = channel.current;
    const sender = listener ?? new BroadcastChannel('proofmesh-model-tiers');
    try {
      sender.postMessage('refresh');
    } finally {
      if (!listener) sender.close();
    }
  };
  const visible = useMemo(
    () =>
      models.filter(
        (model) =>
          (!filter || model.tier === filter) &&
          (!query ||
            model.model_id.toLowerCase().includes(query.toLowerCase()) ||
            model.aliases.some((alias) => alias.toLowerCase().includes(query.toLowerCase()))),
      ),
    [models, filter, query],
  );

  const reset = () => {
    setError('');
    setModelId('');
    setTier('B');
    setAliases('');
    setEditing(null);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (locked || stale) return;
    const id = modelId.trim();
    if (!id) {
      setError('请输入规范 model_id');
      return;
    }
    if (!editing && models.some((model) => model.model_id === id)) {
      setError('该 model_id 已存在，请在列表中选择编辑。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await commands.saveAdminModelTier(client, id, editing?.version ?? 'new', {
        tier,
        aliases: aliases
          .split(/[\n,]/)
          .map((x) => x.trim())
          .filter(Boolean),
      });
      reset();
      afterWrite();
      toast.show('模型目录已保存', { tone: 'success' });
    } catch (caught) {
      writeFailed(caught);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (model: AdminModelTier) => {
    const approved = await confirm({
      title: '删除模型',
      body: `确认删除模型 ${model.model_id} 及其全部别名？没有其他匹配规则时，后续认领将按 U 档处理。`,
      confirmLabel: '确认删除',
      tone: 'danger',
    });
    if (!approved) return;
    setBusy(true);
    setError('');
    try {
      await commands.deleteAdminModelTier(client, model.model_id, model.version);
      if (editing && modelId === model.model_id) reset();
      afterWrite();
      toast.show('模型已删除', { tone: 'success' });
    } catch (caught) {
      writeFailed(caught);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card admin-panel" aria-label="模型目录管理">
      <div className="section-head">
        <div>
          <h2>模型目录</h2>
          <p className="section-intro">全局模型档位与别名。模型试查显示当前身份的实际判定。</p>
        </div>
        <button className="button button-small" disabled={busy} onClick={catalog.refresh}>
          刷新
        </button>
      </div>
      {unsupported ? (
        <p className="notice" role="status">
          当前 Host 尚未提供模型目录管理接口。请更新 Host 后使用；原有模型只读页仍可查看。
        </p>
      ) : null}
      {stale && !unsupported && (
        <p className="field-error" role="alert">
          该模型已被修改或删除，草稿已保留。请复制需要保留的内容，再取消编辑并核对最新目录。
        </p>
      )}
      {error && !unsupported ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {catalog.error && !unsupported ? <p role="alert">{errorMessage(catalog.error)}</p> : null}
      {catalog.loading && !catalog.data ? <p role="status">正在加载模型目录…</p> : null}
      {catalog.data && !unsupported ? (
        <>
          <form className="admin-gate-form" onSubmit={(event) => void save(event)}>
            <label className="field">
              <span className="field-label">规范 model_id</span>
              <input
                className="input"
                value={modelId}
                disabled={!!editing || busy}
                onChange={(e) => setModelId(e.target.value)}
                placeholder="example-model"
              />
            </label>
            <label className="field">
              <span className="field-label">等级</span>
              <select
                className="input"
                disabled={busy}
                value={tier}
                onChange={(e) => setTier(e.target.value)}
              >
                {TIERS.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">别名（逗号或换行分隔）</span>
              <textarea
                className="input"
                disabled={busy}
                rows={2}
                value={aliases}
                onChange={(e) => setAliases(e.target.value)}
              />
            </label>
            <div className="admin-op-row">
              <button className="button button-primary button-small" disabled={locked || !!stale}>
                {busy ? '保存中…' : editing ? '保存修改' : '新增模型'}
              </button>
              {editing ? (
                <button type="button" className="button button-small" disabled={busy} onClick={reset}>
                  取消编辑
                </button>
              ) : null}
            </div>
          </form>
          <div className="admin-op-row">
            <input
              className="input"
              disabled={busy}
              aria-label="搜索模型或别名"
              placeholder="按 ID 或别名搜索"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              className="input"
              disabled={busy}
              aria-label="按等级筛选"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">全部等级</option>
              {TIERS.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </div>
          {visible.length ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>规范 ID</th>
                    <th>等级</th>
                    <th>别名</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((model) => (
                    <tr key={model.model_id}>
                      <td>
                        <code>{model.model_id}</code>
                      </td>
                      <td>
                        <Badge>{model.tier}</Badge>
                      </td>
                      <td>{model.aliases.join(', ') || '—'}</td>
                      <td>
                        <button
                          className="button button-small"
                          disabled={locked || !model.version}
                          onClick={() => {
                            setError('');
                            setEditing(model);
                            setModelId(model.model_id);
                            setTier(model.tier);
                            setAliases(model.aliases.join('\n'));
                          }}
                        >
                          编辑
                        </button>{' '}
                        <button
                          className="button button-small button-quiet"
                          disabled={locked || !model.version}
                          onClick={() => void remove(model)}
                        >
                          删除
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="hint">{models.length ? '没有匹配的模型。' : '模型目录为空。'}</p>
          )}
        </>
      ) : null}
    </section>
  );
}
