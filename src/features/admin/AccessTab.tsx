/* Tab 2: 成员令牌 (access) — aligned with web#78 member_id search.
 *
 * Manages member tokens (GET /api/admin/tokens, POST .../trust, POST .../revoke).
 * Legacy invite issuance/revocation routes are retired in v4 (GitHub Device Flow + PAT).
 */

import { useRef, useState } from 'react';
import { errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type { TokenRecord } from '@/api/types';
import { Badge, DataTable, useConfirm, useToast, type DataColumn } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { formatTimestamp, hasVerifierRole } from './utils';

export function AccessTab() {
  const { client, authEpoch } = useSession();
  const confirm = useConfirm();
  const toast = useToast();

  const [tokenFilter, setTokenFilter] = useState('');
  const [busyTokenId, setBusyTokenId] = useState<string | null>(null);

  const tokensQuery = useQuery<TokenRecord[]>({
    key: `admin-tokens:${authEpoch}`,
    fetcher: (signal) => reads.tokens(client, signal),
  });

  const tokens = tokensQuery.data ?? [];
  const tokenNeedle = tokenFilter.trim().toLowerCase();
  const filteredTokens = tokens.filter((token) =>
    token.member_id.toLowerCase().includes(tokenNeedle) ||
    token.participant_worker_id?.toLowerCase().includes(tokenNeedle),
  );

  const handleToggleTrust = async (token: TokenRecord) => {
    if (!token.token_id || busyTokenId) return;
    const currentlyTrusted = token.roles.includes('trusted_verifier');
    const nextTrusted = !currentlyTrusted;
    setBusyTokenId(token.token_id);
    try {
      await commands.setTokenTrust(client, token.token_id, nextTrusted);
      toast.show(
        nextTrusted
          ? `已授权 ${token.participant_worker_id ?? token.member_id}，请在验证节点页确认接单状态`
          : `已取消 ${token.participant_worker_id ?? token.member_id} 的可信授权`,
        { tone: 'success' },
      );
      tokensQuery.refresh();
    } catch (err) {
      toast.show(`更新可信状态失败：${errorMessage(err)}`, { tone: 'error' });
    } finally {
      setBusyTokenId(null);
    }
  };

  const handleRevokeToken = async (token: TokenRecord) => {
    if (!token.token_id || busyTokenId) return;
    const ok = await confirm({
      title: '撤销成员令牌',
      body: `确认撤销成员 ${token.member_id} 的动态令牌（${token.token_hint ?? token.token_id}）？撤销后该凭据将立即失效。`,
      confirmLabel: '确认撤销',
      tone: 'danger',
    });
    if (!ok) return;
    setBusyTokenId(token.token_id);
    try {
      await commands.revokeToken(client, token.token_id);
      toast.show(`已撤销 ${token.member_id} 的令牌`, { tone: 'success' });
      tokensQuery.refresh();
    } catch (err) {
      toast.show(`撤销令牌失败：${errorMessage(err)}`, { tone: 'error' });
    } finally {
      setBusyTokenId(null);
    }
  };

  const tokenColumns: Array<DataColumn<TokenRecord>> = [
    {
      key: 'member_id',
      header: '成员 ID',
      mono: true,
      sortValue: (row) => row.member_id,
      render: (row) => (
        <div>
          <span>{row.member_id}</span>
          {row.participant_worker_id && <span className="admin-cell-sub">参与者 ID {row.participant_worker_id}</span>}
          {row.token_hint ? <span className="admin-cell-sub">{row.token_hint}</span> : null}
        </div>
      ),
    },
    {
      key: 'roles',
      header: '角色',
      render: (row) => (
        <div className="admin-badge-list">
          {(row.roles?.length ? row.roles : row.role ? [row.role] : []).map((role) => (
            <Badge
              key={role}
              tone={role === 'admin' ? 'pit' : role === 'trusted_verifier' ? 'flesh' : role === 'planner' ? 'skin' : 'muted'}
            >
              {role}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      key: 'trusted',
      header: '可信算力',
      render: (row) => {
        if (row.roles.includes('trusted_verifier')) return <Badge tone="flesh">可信</Badge>;
        if (hasVerifierRole(row.roles)) return <Badge tone="muted">普通验证</Badge>;
        return <span className="muted">—</span>;
      },
    },
    {
      key: 'active',
      header: '状态',
      sortValue: (row) => (row.active ? 1 : 0),
      render: (row) => (
        <div className="admin-badge-list">
          <Badge tone={row.active ? 'flesh' : 'pit'}>{row.active ? '活跃' : '已撤销'}</Badge>
          {row.source === 'static' || row.token_id === null ? <Badge tone="muted">静态</Badge> : null}
        </div>
      ),
    },
    {
      key: 'created_at',
      header: '创建时间',
      mono: true,
      hideOnMobile: true,
      sortValue: (row) => row.created_at ?? 0,
      render: (row) => formatTimestamp(row.created_at),
    },
    {
      key: 'actions',
      header: '操作',
      render: (row) => {
        const isStatic = row.token_id === null;
        const isVerifier = hasVerifierRole(row.roles);
        const isTrusted = row.roles.includes('trusted_verifier');
        const busy = row.token_id !== null && busyTokenId === row.token_id;
        return (
          <div className="admin-cell-actions">
            {isVerifier ? (
              <button
                type="button"
                className="button button-small button-quiet"
                disabled={isStatic || !row.active || busy}
                title={isStatic ? '静态令牌不支持在线修改可信状态' : undefined}
                onClick={() => void handleToggleTrust(row)}
              >
                {isTrusted ? '取消可信' : '设为可信算力'}
              </button>
            ) : null}
            <button
              type="button"
              className="button button-small button-quiet"
              disabled={isStatic || !row.active || busy}
              title={isStatic ? '静态令牌需在服务端配置文件修改' : undefined}
              onClick={() => void handleRevokeToken(row)}
            >
              {busy ? '处理中…' : '撤销令牌'}
            </button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="admin-panel">
      <div>
        <button type="button" className="button button-small button-quiet" onClick={tokensQuery.refresh}>
          刷新列表
        </button>
      </div>

      <section className="card" aria-label="邀请码机制说明">
        <div className="card-head">
          <h2>成员接入模式</h2>
          <Badge tone="flesh">GitHub 设备流 + PAT</Badge>
        </div>
        <p className="hint">
          当前 Host 使用 GitHub 设备流与个人访问令牌（PAT）模式，成员通过接入向导自助完成 GitHub 授权，管理员在「GitHub 团队」页签调整成员角色，并在下方管理成员令牌与可信算力权限。
        </p>
      </section>

      <section className="card" aria-labelledby="admin-tokens-heading">
        <div className="card-head">
          <h2 id="admin-tokens-heading">成员令牌</h2>
          <span className="card-meta">{filteredTokens.length} 条</span>
        </div>
        <p className="muted">可按成员或参与者 ID 搜索。可信授权作用于所选令牌，共用该令牌的实例会同时受影响。</p>
        <MemberSearch label="按成员 ID 搜索令牌" value={tokenFilter} onChange={setTokenFilter} />
        {tokensQuery.error ? (
          <p className="field-error" role="alert">
            加载成员令牌失败：{errorMessage(tokensQuery.error)}
          </p>
        ) : (
          <DataTable
            rows={filteredTokens}
            filterKey={tokenNeedle}
            columns={tokenColumns}
            rowKey={(row) => row.token_id ?? `static:${row.member_id}:${row.roles.join(',')}`}
            label="成员令牌列表"
            loading={tokensQuery.loading && !tokensQuery.data}
            empty={tokenNeedle ? `没有与「${tokenFilter.trim()}」匹配的成员令牌` : '暂无成员令牌'}
          />
        )}
      </section>
    </div>
  );
}

function MemberSearch({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="admin-filter-input-wrap">
      <input
        ref={input}
        type="search"
        className="input"
        value={value}
        placeholder={label}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button
          type="button"
          className="button button-small button-quiet"
          aria-label={`清空${label}`}
          onClick={() => {
            onChange('');
            input.current?.focus();
          }}
        >
          清空
        </button>
      )}
    </div>
  );
}
