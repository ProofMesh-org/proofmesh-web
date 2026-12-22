/* Tab 2: 邀请与令牌 (access) — aligned with web#78 member_id search.
 *
 * Manages invite issuance/revocation (GET/POST /api/admin/invites, POST .../revoke)
 * and member tokens (GET /api/admin/tokens, POST .../trust, POST .../revoke).
 * Independent member filters persist across data refreshes.
 */

import { useMemo, useRef, useState, type FormEvent } from 'react';
import { errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type { CreateInviteResult, InviteRecord, TokenRecord } from '@/api/types';
import { CopyButton } from '@/components/CopyButton';
import { Badge, DataTable, useConfirm, useToast, type DataColumn } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useJoinPolicy } from '@/features/join/useJoinPolicy';
import { withBase } from '@/core/base';
import { useSession } from '@/core/session';
import { formatTimestamp, hasVerifierRole } from './utils';

const INVITE_ROLE_CHOICES: Array<{ id: string; label: string; hint: string }> = [
  { id: 'prover', label: 'Prover', hint: '自动领题与协同探索' },
  { id: 'planner', label: 'Planner', hint: '数学建题与拆解（高级链接）' },
];

function inviteStatus(invite: InviteRecord): { label: string; tone: 'flesh' | 'pit' | 'muted' } {
  if (invite.revoked_at) return { label: '已撤销', tone: 'pit' };
  if (!invite.active) {
    if (invite.uses_count >= invite.max_uses) return { label: '已用尽', tone: 'muted' };
    return { label: '已失效', tone: 'muted' };
  }
  if (invite.expires_at && invite.expires_at * 1000 <= Date.now()) {
    return { label: '已过期', tone: 'muted' };
  }
  return { label: '有效', tone: 'flesh' };
}

const UNSAFE_URL_CHARS = /[\u0000-\u001f\u007f\\]/;

/** Safe absolute URL (http/https without embedded credentials or control chars). */
function safeAbsoluteUrl(value: string): URL | null {
  if (UNSAFE_URL_CHARS.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export function inviteFullUrl(created: CreateInviteResult): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const raw = created.url?.trim();
  if (raw && !UNSAFE_URL_CHARS.test(raw)) {
    if (/^https?:\/\//i.test(raw)) {
      const safe = safeAbsoluteUrl(raw);
      if (safe) {
        if (origin && safe.origin === origin) {
          return `${origin}${withBase(`${safe.pathname}${safe.search}${safe.hash}`)}`;
        }
        return safe.href;
      }
    } else if (raw.startsWith('/') && !raw.startsWith('//')) {
      return `${origin}${withBase(raw)}`;
    }
  }
  const query = new URLSearchParams({ code: created.code, scope: created.role });
  return `${origin}${withBase('/join')}#invite?${query.toString()}`;
}

export function AccessTab() {
  const { client, authEpoch, bootstrap } = useSession();
  const confirm = useConfirm();
  const toast = useToast();
  const invitesRetired = Boolean(bootstrap.github_device_pat);

  const [tokenFilter, setTokenFilter] = useState('');
  const [inviteFilter, setInviteFilter] = useState('');

  /* Invite creation form state. */
  const policy = useJoinPolicy();
  const [selectedRole, setInviteRole] = useState('prover');
  const inviteRole = policy.open ? 'planner' : selectedRole;
  const [uses, setMaxUses] = useState<string | null>(null);
  const maxUses = uses ?? (inviteRole === 'planner' ? '1' : '20');
  const [expiresHours, setExpiresHours] = useState('48');
  const [note, setNote] = useState('');
  const [createError, setCreateError] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<CreateInviteResult | null>(null);

  /* Row mutation busy guards. */
  const [busyInviteId, setBusyInviteId] = useState<string | null>(null);
  const [busyTokenId, setBusyTokenId] = useState<string | null>(null);

  const invitesQuery = useQuery<InviteRecord[]>({
    key: invitesRetired ? null : `admin-invites:${authEpoch}`,
    fetcher: (signal) => reads.invites(client, signal),
  });

  const tokensQuery = useQuery<TokenRecord[]>({
    key: `admin-tokens:${authEpoch}`,
    fetcher: (signal) => reads.tokens(client, signal),
  });

  const invites = invitesQuery.data ?? [];
  const tokens = tokensQuery.data ?? [];

  /* Map invite_id -> unique redeemer member_ids from tokens list. */
  const redeemersByInvite = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const token of tokens) {
      if (!token.invite_id || !token.member_id) continue;
      const list = map.get(token.invite_id);
      if (list) {
        if (!list.includes(token.member_id)) list.push(token.member_id);
      } else {
        map.set(token.invite_id, [token.member_id]);
      }
    }
    return map;
  }, [tokens]);

  const tokenNeedle = tokenFilter.trim().toLowerCase();
  const inviteNeedle = inviteFilter.trim().toLowerCase();
  const filteredTokens = tokens.filter((token) => token.member_id.toLowerCase().includes(tokenNeedle));
  const filteredInvites = invites.filter((invite) => {
    if (!inviteNeedle) return true;
    const redeemers = redeemersByInvite.get(invite.invite_id) ?? [];
    const fields = [...redeemers, invite.invite_id, invite.code_hint, invite.note];
    return fields.some((value) => value?.toLowerCase().includes(inviteNeedle));
  });

  const handleCreateInvite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (createBusy || !policy.ready) return;
    setCreateError('');
    if (new TextEncoder().encode(note.trim()).length > 240) {
      setCreateError('备注不能超过 240 个 UTF-8 字节。');
      return;
    }
    const usesNum = Number(maxUses);
    const hoursNum = Number(expiresHours);
    if (!Number.isInteger(usesNum) || usesNum < 1 || usesNum > 1000) {
      setCreateError('最大使用次数须为 1 至 1000 的整数。');
      return;
    }
    if (!Number.isFinite(hoursNum) || hoursNum < 0.01 || hoursNum > 720) {
      setCreateError('有效期须在 0.01 至 720 小时之间。');
      return;
    }
    setCreateBusy(true);
    try {
      const result = await commands.createInvite(client, {
        role: inviteRole,
        roles: [inviteRole],
        max_uses: usesNum,
        expires_hours: hoursNum,
        note: note.trim(),
      });
      setCreatedInvite(result);
      setNote('');
      toast.show('邀请码已生成，请及时复制保存', { tone: 'success' });
      invitesQuery.refresh();
    } catch (err) {
      const msg = errorMessage(err);
      setCreateError(msg);
      toast.show(`生成邀请码失败：${msg}`, { tone: 'error' });
    } finally {
      setCreateBusy(false);
    }
  };

  const handleRevokeInvite = async (invite: InviteRecord) => {
    if (busyInviteId) return;
    const ok = await confirm({
      title: '撤销邀请码',
      body: `确认撤销邀请码 ${invite.code_hint ?? invite.invite_id}？撤销后新成员将无法继续兑换，已兑换的成员令牌不受影响。`,
      confirmLabel: '确认撤销',
      tone: 'danger',
    });
    if (!ok) return;
    setBusyInviteId(invite.invite_id);
    try {
      await commands.revokeInvite(client, invite.invite_id);
      toast.show('邀请码已撤销', { tone: 'success' });
      invitesQuery.refresh();
    } catch (err) {
      toast.show(`撤销邀请码失败：${errorMessage(err)}`, { tone: 'error' });
    } finally {
      setBusyInviteId(null);
    }
  };

  const handleToggleTrust = async (token: TokenRecord) => {
    if (!token.token_id || busyTokenId) return;
    const currentlyTrusted = token.roles.includes('trusted_verifier');
    const nextTrusted = !currentlyTrusted;
    setBusyTokenId(token.token_id);
    try {
      await commands.setTokenTrust(client, token.token_id, nextTrusted);
      toast.show(nextTrusted ? `已授予 ${token.member_id} 可信算力` : `已取消 ${token.member_id} 的可信算力`, {
        tone: 'success',
      });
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

  const refreshAll = () => {
    if (!invitesRetired) invitesQuery.refresh();
    tokensQuery.refresh();
  };

  const inviteColumns: Array<DataColumn<InviteRecord>> = [
    {
      key: 'code_hint',
      header: '邀请码提示',
      mono: true,
      sortValue: (row) => row.invite_id,
      render: (row) => (
        <div>
          <span>{row.code_hint ?? row.invite_id}</span>
          <span className="admin-cell-sub">{row.invite_id}</span>
        </div>
      ),
    },
    {
      key: 'roles',
      header: '角色',
      render: (row) => {
        const roleList = row.roles?.length ? row.roles : [row.role];
        return (
          <div className="admin-badge-list">
            {roleList.map((role) => (
              <Badge key={role} tone={role === 'planner' ? 'skin' : 'flesh'}>
                {role}
              </Badge>
            ))}
          </div>
        );
      },
    },
    {
      key: 'uses',
      header: '使用次数',
      align: 'right',
      mono: true,
      sortValue: (row) => row.uses_count,
      render: (row) => `${row.uses_count} / ${row.max_uses}`,
    },
    {
      key: 'active',
      header: '状态',
      sortValue: (row) => (row.active ? 1 : 0),
      render: (row) => {
        const status = inviteStatus(row);
        return <Badge tone={status.tone}>{status.label}</Badge>;
      },
    },
    {
      key: 'redeemers',
      header: '兑换人',
      render: (row) => {
        const redeemers = redeemersByInvite.get(row.invite_id) ?? [];
        if (!redeemers.length) return <span className="muted">—</span>;
        return (
          <div className="admin-badge-list">
            {redeemers.map((member) => (
              <Badge key={member} tone="muted">
                {member}
              </Badge>
            ))}
          </div>
        );
      },
    },
    {
      key: 'note',
      header: '备注',
      render: (row) => <div className="admin-cell-wrap">{row.note || '—'}</div>,
    },
    {
      key: 'expires_at',
      header: '有效期至',
      mono: true,
      hideOnMobile: true,
      sortValue: (row) => row.expires_at ?? Number.MAX_SAFE_INTEGER,
      render: (row) => (row.expires_at ? formatTimestamp(row.expires_at) : '永不过期'),
    },
    {
      key: 'actions',
      header: '操作',
      render: (row) => (
        <button
          type="button"
          className="button button-small button-quiet"
          disabled={!row.active || busyInviteId === row.invite_id}
          onClick={() => void handleRevokeInvite(row)}
        >
          {busyInviteId === row.invite_id ? '撤销中…' : '撤销'}
        </button>
      ),
    },
  ];

  const tokenColumns: Array<DataColumn<TokenRecord>> = [
    {
      key: 'member_id',
      header: '成员 ID',
      mono: true,
      sortValue: (row) => row.member_id,
      render: (row) => (
        <div>
          <span>{row.member_id}</span>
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
      key: 'invite_id',
      header: '关联邀请',
      mono: true,
      hideOnMobile: true,
      sortValue: (row) => row.invite_id ?? '',
      render: (row) => row.invite_id ?? '—',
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

  const createdUrl = createdInvite ? inviteFullUrl(createdInvite) : '';

  return (
    <div className="admin-panel">
      <div>
        <button type="button" className="button button-small button-quiet" onClick={refreshAll}>
          刷新列表
        </button>
      </div>

      {invitesRetired ? (
        <section className="card" aria-label="邀请码机制说明">
          <div className="card-head">
            <h2>成员接入模式</h2>
            <Badge tone="flesh">GitHub 设备流 + PAT</Badge>
          </div>
          <p className="hint">
            当前 Host 已启用 GitHub 设备流与个人访问令牌（PAT）模式，旧式邀请码接口已停用。成员通过接入向导自助完成 GitHub 授权，管理员在「GitHub 团队」页签调整成员角色，并在下方管理成员令牌与可信算力权限。
          </p>
        </section>
      ) : (
        <>
      {/* Create invite form */}
      <section className="card" aria-labelledby="admin-create-invite-heading">
        <div className="card-head">
          <h2 id="admin-create-invite-heading">生成新邀请码</h2>
          <span className="card-meta">免重启生效</span>
        </div>

        {policy.open && (
          <div className="cluster">
            普通成员使用 GitHub 直接加入，只有 Planner 需要高级邀请。
            <CopyButton text={`${window.location.origin}${withBase('/join')}#invite`} label="普通链接" />
          </div>
        )}
        <form className="stack" onSubmit={(event) => void handleCreateInvite(event)}>
          <div className="field">
            <span className="field-label">邀请范围</span>
            <div className="admin-role-group" role="group" aria-label="邀请码角色">
              {INVITE_ROLE_CHOICES.filter((choice) => !policy.open || choice.id === 'planner').map((choice) => (
                <label key={choice.id} className="checkbox-row">
                  <input
                    type="radio"
                    name="invite-role"
                    value={choice.id}
                    checked={inviteRole === choice.id}
                    onChange={() => {
                      setInviteRole(choice.id);
                      setMaxUses(null);
                    }}
                  />
                  <span>
                    {choice.label}
                    <small className="muted">（{choice.hint}）</small>
                  </span>
                </label>
              ))}
            </div>
            <span className="field-hint">
              {policy.open ? '高级链接默认仅可使用一次。' : '每个邀请码只选一种范围。需要建题和拆题时选 Planner。两种邀请均可在加入时勾选 Verifier 参与草稿验证。'}
            </span>
          </div>

          <div className="form-grid">
            <label className="field">
              <span className="field-label">最大使用次数</span>
              <input
                type="number"
                className="input"
                min={1}
                max={1000}
                step={1}
                required
                value={maxUses}
                onChange={(event) => setMaxUses(event.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">有效期（小时）</span>
              <input
                type="number"
                className="input"
                min={0.01}
                max={720}
                step="any"
                required
                value={expiresHours}
                onChange={(event) => setExpiresHours(event.target.value)}
              />
            </label>
            <label className="field field-wide">
              <span className="field-label">备注</span>
              <input
                type="text"
                className="input"
                maxLength={240}
                placeholder="例如：第一批协作研究者、外部评审"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
          </div>

          {createError ? (
            <p className="field-error" role="alert">
              {createError}
            </p>
          ) : null}

          <div className="cluster">
            <button type="submit" className="button button-primary button-small" disabled={createBusy || !policy.ready}>
              {createBusy ? '生成中…' : '生成邀请码'}
            </button>
          </div>
        </form>

        {createdInvite ? (
          <div className="admin-secret-card" role="region" aria-label="一次性邀请码" style={{ marginTop: 20 }}>
            <div className="admin-secret-head">
              <div className="cluster">
                <Badge tone="flesh">一次性凭据</Badge>
                <strong>此邀请码仅展示这一次，请立即复制并私下发给成员</strong>
              </div>
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={() => setCreatedInvite(null)}
              >
                关闭提示
              </button>
            </div>
            <div className="stack" data-gap="sm">
              <span className="label">邀请码</span>
              <div className="command">
                <code>{createdInvite.code}</code>
                <CopyButton text={createdInvite.code} label="邀请码" />
              </div>
              <span className="label">完整邀请链接</span>
              <div className="command">
                <code>{createdUrl}</code>
                <CopyButton text={createdUrl} label="邀请链接" />
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* Invites table */}
      <section className="card" aria-labelledby="admin-invites-heading">
        <div className="card-head">
          <h2 id="admin-invites-heading">已发邀请码</h2>
          <span className="card-meta">{filteredInvites.length} 条</span>
        </div>
        <MemberSearch label="按兑换成员 ID 搜索邀请码" value={inviteFilter} onChange={setInviteFilter} />
        {invitesQuery.error ? (
          <p className="field-error" role="alert">
            加载邀请码失败：{errorMessage(invitesQuery.error)}
          </p>
        ) : (
          <DataTable
            rows={filteredInvites}
            filterKey={inviteNeedle}
            columns={inviteColumns}
            rowKey={(row) => row.invite_id}
            label="邀请码列表"
            loading={invitesQuery.loading && !invitesQuery.data}
            empty={inviteNeedle ? `没有与「${inviteFilter.trim()}」匹配的邀请码` : '尚未生成邀请码'}
          />
        )}
      </section>
        </>
      )}

      {/* Member tokens table */}
      <section className="card" aria-labelledby="admin-tokens-heading">
        <div className="card-head">
          <h2 id="admin-tokens-heading">成员令牌</h2>
          <span className="card-meta">{filteredTokens.length} 条</span>
        </div>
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
