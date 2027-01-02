/* Personal Access Token (`pmt_`) self-service panel for the Account page.
 *
 * Manages member-scoped PAT issuance, prefix-only listing, and single-token
 * revocation. Plaintext secrets live solely in ephemeral component state and
 * are never persisted to browser storage or table rows.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage, type ApiClient } from '@/api/client';
import { hasPersonalTokensCapability } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import type { AgentsReport, CreateMemberPatBody, CreatedMemberPat, MemberPatRecord } from '@/api/types';
import { Badge, CopyButton, useConfirm, useToast } from '@/components/ui';
import { WorkList } from './WorkList';
import { formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { formatTimestamp, roleTone, sanitizeSecretError } from './format';

const MAX_ACTIVE_PATS = 20;
const MAX_LABEL_BYTES = 128;

const EXPIRY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '永不过期' },
  { value: '24', label: '1 天（24 小时）' },
  { value: '168', label: '7 天（168 小时）' },
  { value: '720', label: '30 天（720 小时）' },
  { value: '2160', label: '90 天（2160 小时）' },
  { value: '8760', label: '365 天（8760 小时）' },
];

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function patStatusMeta(pat: MemberPatRecord): { label: string; tone: 'flesh' | 'pit' | 'muted' } {
  if (pat.active) return { label: '有效', tone: 'flesh' };
  if (pat.revoked_at !== null && pat.revoked_at !== undefined) {
    return { label: '已吊销', tone: 'pit' };
  }
  return { label: '已过期', tone: 'muted' };
}

function uniqueSortedRoles(roles: string[]): string[] {
  return Array.from(new Set(roles.map((r) => r.trim()).filter(Boolean))).sort();
}

export interface PersonalTokensSectionProps {
  /** Cache-busting key reflecting current member/session identity. */
  identityKey: string;
  /** Roles currently granted to the signed-in member (for optional down-scoping). */
  availableRoles: string[];
  /** Scroll/focus this section when opened directly via `/account/tokens`. */
  autoFocusSection?: boolean;
  activity?: AgentsReport | null;
  onRevoke?: () => void;
  onRefresh?: () => void;
}

export function PersonalTokensSection({
  identityKey,
  availableRoles,
  autoFocusSection = false,
  activity,
  onRevoke,
  onRefresh,
}: PersonalTokensSectionProps) {
  const { client, bootstrap } = useSession();
  const patEnabled = hasPersonalTokensCapability(bootstrap);
  const confirm = useConfirm();
  const toast = useToast();
  const sectionRef = useRef<HTMLElement | null>(null);

  const rolesSignature = useMemo(() => uniqueSortedRoles(availableRoles).join(','), [availableRoles]);
  const normalizedRoles = useMemo(
    () => (rolesSignature ? rolesSignature.split(',') : []),
    [rolesSignature],
  );

  const [createdPat, setCreatedPat] = useState<CreatedMemberPat | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const tokensQuery = useQuery<MemberPatRecord[]>({
    key: patEnabled ? `account-pats:${identityKey}` : null,
    enabled: patEnabled,
    clearDataOnUnauthorized: true,
    fetcher: (signal) => reads.meTokens(client, signal),
  });

  /* Never leak a previously minted plaintext secret across identity switches. */
  useEffect(() => {
    setCreatedPat(null);
  }, [identityKey]);

  useEffect(() => {
    if (!autoFocusSection || !sectionRef.current) return;
    sectionRef.current.focus({ preventScroll: true });
    if (typeof sectionRef.current.scrollIntoView === 'function') {
      sectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [autoFocusSection]);

  const tokens = tokensQuery.data ?? [];
  const active = tokens.filter((item) => item.active);
  const history = tokens.filter((item) => !item.active);

  const handlePatCreated = useCallback(
    (created: CreatedMemberPat) => {
      setCreatedPat(created);
      const { token: _secret, notice: _notice, ...record } = created;
      tokensQuery.mutate((prev) => [
        record,
        ...(prev ?? []).filter((item) => item.token_id !== record.token_id),
      ]);
      tokensQuery.refresh();
      toast.show(`已签发个人访问令牌 ${record.token_hint}，请立即复制保存明文`, { tone: 'success' });
    },
    [tokensQuery.mutate, tokensQuery.refresh, toast],
  );

  const handleRevoke = useCallback(
    async (pat: MemberPatRecord) => {
      const descriptor = pat.label ? `「${pat.label}」（${pat.token_hint}）` : pat.token_hint;
      const ok = await confirm({
        title: '吊销个人访问令牌',
        body: `确定吊销令牌 ${descriptor}（创建于 ${formatTimestamp(pat.created_at)}，最近使用：${pat.last_used_at ? formatTimestamp(pat.last_used_at) : '暂无记录'}）吗？吊销后使用该令牌的 CLI / 脚本 / 节点将立即失效，相关租约可能被释放。你当前的网页登录会话不受影响。`,
        confirmLabel: '确认吊销',
        cancelLabel: '取消',
        tone: 'danger',
      });
      if (!ok) return;

      setRevokingId(pat.token_id);
      try {
        const updated = await commands.revokeMemberPat(client, pat.token_id);
        setCreatedPat((current) => (current?.token_id === pat.token_id ? null : current));
        tokensQuery.mutate((prev) =>
          (prev ?? []).map((item) => (item.token_id === updated.token_id ? updated : item)),
        );
        tokensQuery.refresh();
        onRevoke?.();
        sectionRef.current?.focus({ preventScroll: true });
        toast.show(`已吊销令牌 ${pat.token_hint}，当前网页登录会话不受影响`, { tone: 'success' });
      } catch (error) {
        toast.show(errorMessage(error), { tone: 'error' });
      } finally {
        setRevokingId(null);
      }
    },
    [client, confirm, toast, tokensQuery.mutate, tokensQuery.refresh, onRevoke],
  );

  function refreshList() {
    tokensQuery.refresh();
    onRefresh?.();
  }

  function tokenRow(pat: MemberPatRecord) {
    const state = patStatusMeta(pat);
    const ping = pat.active && activity?.pat_pings?.[pat.token_id];
    const claims = activity?.work?.filter((item) => item.claim_token_id === pat.token_id);
    const current = claims?.filter((item) => item.phase !== 'verified').length;
    return (
      <details className="account-activity" key={pat.token_id}>
        <summary>
          <strong>{pat.label || '未命名令牌'}</strong>{' '}
          <span className="mono">{pat.token_hint}</span>{' '}
          {uniqueSortedRoles(pat.roles.length ? pat.roles : [pat.role]).map((role) => (
            <Badge key={role} tone={roleTone(role)}>{role}</Badge>
          ))}{' '}
          {!pat.active && <Badge tone={state.tone}>{state.label}</Badge>}
          {current ? <Badge tone="skin">关联节点 {current}</Badge> : null}
          <span className="hint account-last-use">
            {pat.last_used_at ? `最近使用 ${formatTimestamp(pat.last_used_at)}` : '暂无使用记录'}
          </span>
          {ping && <span className="hint account-last-use">客户端心跳 {formatTimestamp(ping)}</span>}
        </summary>
        <p className="hint">
          创建于 {formatTimestamp(pat.created_at)} · {pat.expires_at ? `到期于 ${formatTimestamp(pat.expires_at)}` : '永不过期'}
        </p>
        {claims?.length ? <WorkList work={claims} compact /> : (
          <p className="hint">{claims ? '没有关联的进行中任务或近一小时通过记录。' : '暂时没有可查询的认领明细。'}</p>
        )}
        {pat.active && (
          <button type="button" className="button button-small button-quiet account-danger-outline"
            disabled={revokingId === pat.token_id} onClick={() => void handleRevoke(pat)}>
            {revokingId === pat.token_id ? '吊销中…' : '吊销'}
          </button>
        )}
      </details>
    );
  }

  const endpointUnavailable = tokensQuery.error instanceof ApiError && tokensQuery.error.status === 404;
  const endpointForbidden = tokensQuery.error instanceof ApiError && tokensQuery.error.status === 403;

  if (!patEnabled) {
    return (
      <section
        ref={sectionRef}
        tabIndex={-1}
        id="personal-tokens"
        className="card account-section"
        aria-label="个人访问令牌"
      >
        <div className="account-section-head">
          <div className="account-section-title">
            <h2>个人访问令牌（PAT）</h2>
            <Badge tone="muted">未启用</Badge>
          </div>
        </div>
        <div className="empty-state" role="status">
          <p className="muted">
            当前自托管 Host 未启用 agents 能力组或 GitHub Web 登录，未挂载个人访问令牌自签发接口。
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      id="personal-tokens"
      className="card account-section"
      aria-label="个人访问令牌"
    >
      <div className="account-section-head">
        <div className="account-section-title">
          <h2>个人访问令牌（PAT）</h2>
          {!endpointUnavailable && !endpointForbidden ? (
            <Badge tone={active.length > 0 ? 'flesh' : 'muted'}>
              有效 {formatInteger(active.length)} / {MAX_ACTIVE_PATS}
            </Badge>
          ) : null}
        </div>
        {!endpointUnavailable && !endpointForbidden ? (
          <button
            type="button"
            className="button button-small button-quiet"
            disabled={tokensQuery.loading}
            onClick={refreshList}
          >
            {tokensQuery.loading ? '刷新中…' : '刷新列表'}
          </button>
        ) : null}
      </div>

      <p className="hint">
        最近使用包含自动保活。客户端心跳仅表示该令牌有连接，具体 Agent 是否在线未知。
      </p>

      {endpointUnavailable ? (
        <p className="hint">当前 Host 暂未开启个人访问令牌自签发接口。</p>
      ) : endpointForbidden ? (
        <p className="hint">当前凭据无权管理个人访问令牌，请使用具名成员账号登录。</p>
      ) : (
        <>
          {createdPat ? (
            <div className="account-pat-secret-banner" role="region" aria-label="新签发的个人令牌">
              <div className="account-pat-secret-head">
                <span className="account-welcome-title">
                  新令牌已签发{createdPat.label ? `：${createdPat.label}` : ''}
                </span>
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => setCreatedPat(null)}
                >
                  我已保存，隐藏明文
                </button>
              </div>
              <p className="account-welcome-sub">
                此明文令牌仅显示这一次，刷新或离开页面后将无法再次查看，请立即复制保存。
              </p>
              <div className="account-pat-secret-row">
                <code className="account-pat-code" data-testid="created-pat-plaintext">
                  {createdPat.token}
                </code>
                <CopyButton text={createdPat.token} label="个人访问令牌" />
              </div>
            </div>
          ) : null}

          {tokensQuery.error ? (
            <div className="notice" role="alert">
              <span>暂时无法读取个人访问令牌列表：{errorMessage(tokensQuery.error)}</span>{' '}
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={refreshList}
              >
                重试
              </button>
            </div>
          ) : (
            <div role="region" aria-label="个人访问令牌列表">
              {tokensQuery.loading && !tokensQuery.data ? <p>正在读取令牌…</p> : null}
              {tokensQuery.data && !tokens.length ? <p className="hint">暂无个人访问令牌。</p> : null}
              {active.slice(0, 3).map(tokenRow)}
              {active.length > 3 && (
                <details className="account-activity">
                  <summary>其他有效令牌（{active.length - 3}）</summary>
                  {active.slice(3).map(tokenRow)}
                </details>
              )}
              {history.length > 0 && (
                <details className="account-activity">
                  <summary>历史令牌（{history.length}）</summary>
                  <div className="account-pat-history">{history.map(tokenRow)}</div>
                </details>
              )}
            </div>
          )}
          <PatIssuanceForm
            key={identityKey}
            client={client}
            normalizedRoles={normalizedRoles}
            hasPendingSecret={createdPat !== null}
            onCreated={handlePatCreated}
          />
        </>
      )}
    </section>
  );
}

function PatIssuanceForm({
  client,
  normalizedRoles,
  hasPendingSecret,
  onCreated,
}: {
  client: ApiClient;
  normalizedRoles: string[];
  hasPendingSecret: boolean;
  onCreated: (created: CreatedMemberPat) => void;
}) {
  const toast = useToast();
  const labelInputId = useId();
  const expirySelectId = useId();
  const [label, setLabel] = useState('');
  const [expiresHours, setExpiresHours] = useState('');
  const [selectedRoles, setSelectedRoles] = useState<string[]>(normalizedRoles);
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setSelectedRoles(normalizedRoles);
  }, [normalizedRoles]);

  const toggleRole = (role: string) => {
    setFormError('');
    setSelectedRoles((current) =>
      current.includes(role) ? current.filter((item) => item !== role) : [...current, role].sort(),
    );
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating) return;
    if (hasPendingSecret) {
      setFormError('请先确认已保存当前令牌明文，再签发下一枚令牌。');
      return;
    }
    const trimmedLabel = label.trim();
    if (utf8ByteLength(trimmedLabel) > MAX_LABEL_BYTES) {
      setFormError(`备注长度不能超过 ${MAX_LABEL_BYTES} 字节。`);
      return;
    }
    if (normalizedRoles.length > 1 && selectedRoles.length === 0) {
      setFormError('请至少保留一个令牌角色。');
      return;
    }

    const body: CreateMemberPatBody = { label: trimmedLabel };
    if (normalizedRoles.length > 1 && selectedRoles.length < normalizedRoles.length) {
      body.roles = selectedRoles;
    }
    if (expiresHours !== '') {
      const parsedHours = Number(expiresHours);
      if (!Number.isFinite(parsedHours) || parsedHours < 0.01 || parsedHours > 8760) {
        setFormError('有效期参数无效，请重新选择。');
        return;
      }
      body.expires_hours = parsedHours;
    }

    setCreating(true);
    setFormError('');
    try {
      const created = await commands.createMemberPat(client, body);
      setLabel('');
      setExpiresHours('');
      setSelectedRoles(normalizedRoles);
      onCreated(created);
    } catch (error) {
      const message = sanitizeSecretError(errorMessage(error), trimmedLabel);
      setFormError(message);
      toast.show(message, { tone: 'error' });
    } finally {
      setCreating(false);
    }
  };

  return (
    <form className="account-pat-form" onSubmit={(event) => void handleCreate(event)}>
      <div className="account-pat-form-grid">
        <div className="field">
          <label className="field-label" htmlFor={labelInputId}>
            令牌备注（可选）
          </label>
          <input
            id={labelInputId}
            type="text"
            className="input"
            value={label}
            maxLength={MAX_LABEL_BYTES}
            placeholder="例如：本机 CLI / LAMPAS 算力机 / Lean4 研究台"
            autoComplete="off"
            disabled={creating}
            onChange={(event) => {
              setLabel(event.target.value);
              if (formError) setFormError('');
            }}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor={expirySelectId}>
            有效期
          </label>
          <select
            id={expirySelectId}
            className="input"
            value={expiresHours}
            disabled={creating}
            onChange={(event) => setExpiresHours(event.target.value)}
          >
            {EXPIRY_OPTIONS.map((option) => (
              <option key={option.value || 'never'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {normalizedRoles.length > 1 ? (
        <fieldset className="account-role-fieldset">
          <legend>授予角色（仅限当前账号已拥有角色的范围内）</legend>
          <div className="account-role-options">
            {normalizedRoles.map((role) => {
              const checked = selectedRoles.includes(role);
              return (
                <label key={role} className="account-role-option" data-checked={checked}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={creating}
                    onChange={() => toggleRole(role)}
                  />
                  <span>{role}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      {formError ? (
        <p className="field-error" role="alert">
          {formError}
        </p>
      ) : null}

      <div className="account-pat-form-actions">
        <button type="submit" className="button button-primary" disabled={creating || hasPendingSecret}>
          {creating ? '签发中…' : '签发个人令牌'}
        </button>
      </div>
    </form>
  );
}
