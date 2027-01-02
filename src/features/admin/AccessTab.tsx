/* Tab 2: 成员令牌 (access) — aligned with web#78 & #291 member/role search & truthful PAT status.
 *
 * Manages member tokens (GET /api/admin/tokens, POST .../trust, POST .../revoke).
 * Legacy invite issuance/revocation routes are retired in v4 (GitHub Device Flow + PAT).
 */

import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { hasVerifierPool } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import type { TokenRecord } from '@/api/types';
import { Badge, DataTable, useToast, type DataColumn } from '@/components/ui';
import { useSession } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { AdminPreview, uncertainWrite, useAdminConfirm } from './AdminPreview';
import { useAdminRead } from './useAdminRead';
import { formatTimestamp, hasVerifierRole } from './utils';

const ROLE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '全部角色' },
  { value: 'admin', label: 'admin' },
  { value: 'planner', label: 'planner' },
  { value: 'prover', label: 'prover' },
  { value: 'verifier', label: 'verifier' },
  { value: 'draft_verifier', label: 'draft_verifier' },
  { value: 'trusted_verifier', label: 'trusted_verifier' },
];

export type TokenStatusKind = 'active' | 'revoked' | 'expired' | 'inactive';

/** Distinguish active, revoked, expired, and otherwise inactive tokens without assuming `!active` means revoked. */
export function tokenStatusMeta(
  row: TokenRecord,
  nowMs = Date.now(),
): { kind: TokenStatusKind; label: string; tone: 'flesh' | 'pit' | 'muted' } {
  if (row.active) return { kind: 'active', label: '有效', tone: 'flesh' };
  if (row.revoked_at !== null && row.revoked_at !== undefined) {
    return { kind: 'revoked', label: '已吊销', tone: 'pit' };
  }
  if (typeof row.expires_at === 'number' && Number.isFinite(row.expires_at) && row.expires_at * 1000 <= nowMs) {
    return { kind: 'expired', label: '已过期', tone: 'muted' };
  }
  return { kind: 'inactive', label: '已失效', tone: 'muted' };
}

function tokenRoles(row: TokenRecord): string[] {
  return row.roles?.length ? row.roles : row.role ? [row.role] : [];
}

function formatExpiry(row: TokenRecord): string {
  if (row.source === 'static' || row.token_id === null) return '—';
  if (row.expires_at === null) return '永不过期';
  if (row.expires_at === undefined) return '—';
  return formatTimestamp(row.expires_at);
}

export function AccessTab() {
  const { client, authEpoch, bootstrap } = useSession();
  const supportsPool = hasVerifierPool(bootstrap);
  const toast = useToast();

  const [tokenFilter, setTokenFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [selectedMember, setSelectedMember] = useState<string | null>(null);
  const [busyTokenId, setBusyTokenId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ message: string; verified: boolean } | null>(null);

  const tokensQuery = useAdminRead<TokenRecord[]>({
    key: `admin-tokens:${authEpoch}`,
    fetcher: (signal) => reads.tokens(client, signal),
  });

  const tokens = tokensQuery.data ?? [];
  const deferredTokenFilter = useDeferredValue(tokenFilter);
  const tokenNeedle = (tokens.length >= 250 ? deferredTokenFilter : tokenFilter)
    .trim()
    .toLowerCase();

  const indexedTokens = useMemo(
    () =>
      tokens.map((token) => ({
        token,
        roles: tokenRoles(token),
        searchText: `${token.member_id}\n${token.participant_worker_id ?? ''}\n${token.label ?? ''}\n${token.token_hint ?? ''}`.toLowerCase(),
      })),
    [tokens],
  );

  const roleAndSearchMatched = useMemo(
    () =>
      indexedTokens
        .filter((item) => {
          if (roleFilter && !item.roles.includes(roleFilter)) return false;
          if (!tokenNeedle) return true;
          return item.searchText.includes(tokenNeedle);
        })
        .map((item) => item.token),
    [indexedTokens, roleFilter, tokenNeedle],
  );

  const memberSummaries = useMemo(() => {
    const map = new Map<string, { memberId: string; active: number; total: number }>();
    for (const token of roleAndSearchMatched) {
      const entry = map.get(token.member_id) ?? { memberId: token.member_id, active: 0, total: 0 };
      entry.total += 1;
      if (token.active) entry.active += 1;
      map.set(token.member_id, entry);
    }
    return [...map.values()].sort((a, b) => b.active - a.active || a.memberId.localeCompare(b.memberId));
  }, [roleAndSearchMatched]);

  const effectiveMember =
    selectedMember && memberSummaries.some((item) => item.memberId === selectedMember)
      ? selectedMember
      : null;
  const memberPillsRef = useSlidingIndicator<HTMLDivElement>(effectiveMember ?? '');

  const filteredTokens = useMemo(
    () => (effectiveMember ? roleAndSearchMatched.filter((t) => t.member_id === effectiveMember) : roleAndSearchMatched),
    [roleAndSearchMatched, effectiveMember],
  );

  const activeTokens = useMemo(() => filteredTokens.filter((token) => token.active), [filteredTokens]);
  const historyTokens = useMemo(() => filteredTokens.filter((token) => !token.active), [filteredTokens]);
  const filterKey = `${tokenNeedle}|${roleFilter}|${effectiveMember ?? ''}`;
  const { review, isCurrent } = useAdminConfirm(filterKey);
  const currentTokens = useRef(tokens);
  currentTokens.current = tokens;

  const handleToggleTrust = async (token: TokenRecord) => {
    if (!token.token_id || token.source === 'static' || !token.active || busyTokenId) return;
    const currentlyTrusted = tokenRoles(token).includes('trusted_verifier');
    const nextTrusted = !currentlyTrusted;
    const target = token.participant_worker_id ?? token.member_id;
    const confirmed = await review({
      title: nextTrusted ? '设为可信算力' : '取消可信授权',
      body: (
        <AdminPreview rows={[
          ['成员', <bdi>{token.member_id}</bdi>],
          ['令牌', <bdi>{token.token_hint || '未提供掩码'}{token.label ? ` · ${token.label}` : ''}</bdi>],
          ['参与者', <bdi>{target}</bdi>],
          ['变更', nextTrusted ? '普通验证 → 可信验证' : '可信验证 → 普通验证'],
        ]}>
          <p>{nextTrusted
            ? '同一令牌下的所有验证实例将获得可信授权。能否领取正式作业还取决于自检、调度和余量。'
            : '同一令牌下的所有验证实例将失去可信授权，不能再凭此授权领取新的正式作业。'}</p>
          <p className="hint">可在成员令牌页再次切换授权。{supportsPool && '请在验证节点页核对实际接单状态。'}</p>
        </AdminPreview>
      ),
      confirmLabel: nextTrusted ? '确认设为可信' : '确认取消可信',
    });
    if (!confirmed) return;
    setBusyTokenId(token.token_id);
    setReceipt(null);
    try {
      // There is no expected_roles field on this endpoint. Check the actual token before writing.
      const before = await reads.tokens(client);
      if (!isCurrent()) {
        setReceipt({ message: '操作目标已改变，本次未提交。请重新选择令牌。', verified: false });
        return;
      }
      const current = before.find((item) => item.token_id === token.token_id);
      if (!current?.active || current.source === 'static' || current.member_id !== token.member_id ||
          current.participant_worker_id !== token.participant_worker_id || !hasVerifierRole(tokenRoles(current)) ||
          tokenRoles(current).includes('trusted_verifier') !== currentlyTrusted) {
        tokensQuery.mutate(before);
        setReceipt({ message: '令牌或可信状态已变化，本次未提交。请核对最新记录。', verified: false });
        return;
      }
      let uncertain = false;
      try {
        await commands.setTokenTrust(client, token.token_id, nextTrusted);
      } catch (err) {
        if (!uncertainWrite(err)) {
          setReceipt({ message: `更新可信状态失败：${errorMessage(err)}`, verified: false });
          return;
        }
        uncertain = true;
      }
      if (!isCurrent()) {
        tokensQuery.refresh();
        return;
      }
      try {
        const rows = await reads.tokens(client);
        tokensQuery.mutate(rows);
        const actual = rows.find((row) => row.token_id === token.token_id && row.member_id === token.member_id);
        const verified = Boolean(actual?.active && tokenRoles(actual).includes('trusted_verifier') === nextTrusted);
        setReceipt({
          verified,
          message: verified
            ? `${uncertain ? '写入回执不明。' : ''}已回读 ${target} 的令牌，当前${nextTrusted ? '已获可信授权' : '已取消可信授权'}。`
            : `${target} 的令牌回读结果与预期不符。请刷新列表核对，未自动重试。`,
        });
      } catch (err) {
        setReceipt({ message: `可信状态暂未确认。回读失败：${errorMessage(err)}。请刷新列表核对。`, verified: false });
        tokensQuery.refresh();
      }
    } catch (err) {
      setReceipt({ message: `核对令牌失败，本次未提交：${errorMessage(err)}`, verified: false });
    } finally {
      setBusyTokenId(null);
    }
  };

  const handleRevokeToken = async (token: TokenRecord) => {
    if (!token.token_id || token.source === 'static' || !token.active || busyTokenId) return;
    const labelPart = token.label?.trim() ? `「${token.label.trim()}」` : '';
    const ok = await review({
      title: '撤销成员令牌',
      body: `确认撤销成员 ${token.member_id} 的动态令牌${labelPart}（${token.token_hint ?? token.token_id}）？撤销后使用该令牌的 CLI、脚本及关联验证节点将立即失去访问权限；若这是该成员最后一枚活跃 Prover 令牌，其名下租约将被释放。`,
      confirmLabel: '确认撤销',
      tone: 'danger',
    });
    if (!ok) return;
    if (!currentTokens.current.some((row) => row.token_id === token.token_id && row.member_id === token.member_id &&
        row.active && row.source !== 'static')) {
      setReceipt({ message: '令牌状态已改变，本次未撤销。请核对最新记录。', verified: false });
      return;
    }
    setBusyTokenId(token.token_id);
    setReceipt(null);
    try {
      await commands.revokeToken(client, token.token_id);
      toast.show(`已撤销 ${token.member_id} 的令牌`, { tone: 'success' });
      tokensQuery.refresh();
    } catch (err) {
      if (uncertainWrite(err)) {
        setReceipt({ message: '撤销结果尚未确认。已请求重新读取令牌列表，请核对状态。', verified: false });
        tokensQuery.refresh();
      } else {
        toast.show(`撤销令牌失败：${errorMessage(err)}`, { tone: 'error' });
      }
    } finally {
      setBusyTokenId(null);
    }
  };

  const tokenColumns: Array<DataColumn<TokenRecord>> = [
    {
      key: 'member_id',
      header: '成员 / 备注',
      mono: true,
      sortValue: (row) => row.member_id,
      render: (row) => (
        <div>
          <span>{row.member_id}</span>
          {row.label?.trim() ? <span className="admin-cell-sub">备注 {row.label.trim()}</span> : null}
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
          {tokenRoles(row).map((role) => (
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
        if (tokenRoles(row).includes('trusted_verifier')) return <Badge tone="flesh">可信</Badge>;
        if (hasVerifierRole(tokenRoles(row))) return <Badge tone="muted">普通验证</Badge>;
        return <span className="muted">—</span>;
      },
    },
    {
      key: 'active',
      header: '状态',
      sortValue: (row) => (row.active ? 1 : 0),
      render: (row) => {
        const status = tokenStatusMeta(row);
        return (
          <div>
            <div className="admin-badge-list">
              <Badge tone={status.tone}>{status.label}</Badge>
              {row.source === 'static' || row.token_id === null ? <Badge tone="muted">静态</Badge> : null}
            </div>
            {row.revoked_at ? <span className="admin-cell-sub">吊销于 {formatTimestamp(row.revoked_at)}</span> : null}
          </div>
        );
      },
    },
    {
      key: 'expires_at',
      header: '过期时间',
      mono: true,
      hideOnMobile: true,
      sortValue: (row) => row.expires_at ?? Number.MAX_SAFE_INTEGER,
      render: (row) => formatExpiry(row),
    },
    {
      key: 'created_at',
      header: '创建时间',
      mono: true,
      hideOnMobile: true,
      sortValue: (row) => row.created_at ?? 0,
      render: (row) => (
        <div>
          <span>{formatTimestamp(row.created_at)}</span>
          {row.last_used_at ? <span className="admin-cell-sub">最近使用 {formatTimestamp(row.last_used_at)}</span> : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      render: (row) => {
        const isStatic = !row.token_id || row.source === 'static';
        const isVerifier = hasVerifierRole(tokenRoles(row));
        const isTrusted = tokenRoles(row).includes('trusted_verifier');
        const busy = row.token_id !== null && busyTokenId === row.token_id;
        return (
          <div className="admin-cell-actions">
            {isVerifier ? (
              <button
                type="button"
                className="button button-small button-danger"
                disabled={isStatic || !row.active || busyTokenId !== null}
                title={isStatic ? '静态令牌不支持在线修改可信状态' : undefined}
                onClick={() => void handleToggleTrust(row)}
              >
                {isTrusted ? '取消可信' : '设为可信算力'}
              </button>
            ) : null}
            <button
              type="button"
              className="button button-small button-danger"
              disabled={isStatic || !row.active || busyTokenId !== null}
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

  const hasFilters = Boolean(tokenNeedle || roleFilter || effectiveMember);

  return (
    <div className="admin-panel">
      <div>
        <button type="button" className="button button-small button-quiet" disabled={busyTokenId !== null}
          onClick={() => { setReceipt(null); tokensQuery.refresh(); }}>
          刷新列表
        </button>
      </div>
      {receipt && (
        <p role={receipt.verified ? 'status' : 'alert'} className={receipt.verified ? 'notice' : 'field-error'}>
          {receipt.message}
          {receipt.verified && supportsPool && <Link to="/admin?tab=verifiers">核对节点接单状态</Link>}
        </p>
      )}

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
          <span className="card-meta">
            有效 {activeTokens.length} 条{historyTokens.length > 0 ? ` · 历史 ${historyTokens.length} 条` : ''}
          </span>
        </div>
        <p className="muted">
          可按成员、备注、参与者 ID 或角色筛选，并可点选成员查看其名下 PAT。静态令牌需在服务端配置中调整，过期或已吊销记录归入历史区。
        </p>
        <div className="admin-filter-bar" role="search" aria-label="筛选成员令牌">
          <MemberSearch label="按成员 ID 搜索令牌" value={tokenFilter} onChange={setTokenFilter} />
          <label className="admin-filter-select">
            <span className="sr-only">按角色筛选令牌</span>
            <select
              className="select select-small"
              aria-label="按角色筛选令牌"
              value={roleFilter}
              onChange={(event) => setRoleFilter(event.target.value)}
            >
              {ROLE_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          {effectiveMember ? (
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={() => setSelectedMember(null)}
            >
              显示全部成员（当前：{effectiveMember}）
            </button>
          ) : null}
        </div>

        {memberSummaries.length > 1 ? (
          <div ref={memberPillsRef} className="admin-member-pills sliding-tabs" role="group" aria-label="按成员查看 PAT">
            <span className="sliding-indicator" aria-hidden="true" />
            <button
              type="button"
              className="filter-pill"
              aria-pressed={effectiveMember === null}
              onClick={() => setSelectedMember(null)}
            >
              <span>全部成员</span>
              <span className="filter-pill-count">{memberSummaries.length}</span>
            </button>
            {memberSummaries.map((item) => (
              <button
                key={item.memberId}
                type="button"
                className="filter-pill"
                aria-pressed={effectiveMember === item.memberId}
                onClick={() => setSelectedMember((curr) => (curr === item.memberId ? null : item.memberId))}
              >
                <span className="mono-text">{item.memberId}</span>
                <span className="filter-pill-count">
                  {item.active}/{item.total}
                </span>
              </button>
            ))}
          </div>
        ) : null}

        {tokensQuery.error ? (
          <p className="field-error" role="alert">
            加载成员令牌失败：{errorMessage(tokensQuery.error)}
          </p>
        ) : (
          <>
            <DataTable
              rows={activeTokens}
              filterKey={filterKey}
              columns={tokenColumns}
              rowKey={(row) => row.token_id ?? `static:${row.member_id}:${row.roles.join(',')}`}
              label="成员令牌列表"
              loading={tokensQuery.loading && !tokensQuery.data}
              empty={
                historyTokens.length > 0
                  ? '当前无有效令牌（下方历史区有匹配记录）'
                  : hasFilters
                    ? `没有与当前筛选条件匹配的成员令牌`
                    : '暂无成员令牌'
              }
            />
            <details
              className="admin-details"
              data-empty={historyTokens.length === 0 ? 'true' : undefined}
              open={activeTokens.length === 0 && historyTokens.length > 0}
            >
              <summary>
                <span>历史 / 已失效令牌（过期、吊销或停用）</span>
                <span className="card-meta">{historyTokens.length} 条</span>
              </summary>
              {historyTokens.length === 0 ? (
                <p className="muted" style={{ padding: '12px 16px', margin: 0 }}>
                  暂无过期、已吊销或已失效的历史令牌记录。
                </p>
              ) : (
                <DataTable
                  rows={historyTokens}
                  filterKey={filterKey}
                  columns={tokenColumns}
                  rowKey={(row) => row.token_id ?? `static:${row.member_id}:${row.roles.join(',')}`}
                  label="历史成员令牌列表"
                  pageSize={10}
                />
              )}
            </details>
          </>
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
