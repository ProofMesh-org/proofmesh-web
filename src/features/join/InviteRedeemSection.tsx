/* Section 3 — Invite code redemption (`#invite`, `?code=...`, `#invite?code=...`).
 *
 * GitHub hosts bind in AccountPage. Only token hosts redeem here.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { commands, paths } from '@/api/endpoints';
import type { RedeemResponse } from '@/api/types';
import { CopyButton } from '@/components/CopyButton';
import { Badge, useToast } from '@/components/ui';
import { useJoinPolicy } from './useJoinPolicy';
import { githubBindingState, useSession } from '@/core/session';
import {
  MEMBER_ID_ERROR,
  MEMBER_ID_HINT,
  buildRedeemRoles,
  saveGithubInvite,
  clearGithubInvite,
  isValidMemberId,
  parseInviteLocation,
  type InviteScope,
  type RedeemRoleKey,
  type RedeemRoleSelection,
} from './invite';

const ROLE_OPTIONS: Array<{ key: RedeemRoleKey; label: string; desc: string }> = [
  { key: 'prover', label: 'Prover', desc: '认领证明节点、提交 Lean 证明草稿与最终证明' },
  { key: 'planner', label: 'Planner', desc: '创建与拆分证明任务、指导节点并审批重拆提案' },
  { key: 'verifier', label: 'Verifier', desc: '接入远程验证算力节点（需邀请支持）' },
  { key: 'researcher', label: 'Researcher', desc: '参与协同探索工单（兑换时自动映射 Prover 权限）' },
];

export function InviteRedeemSection() {
  const { bootstrap, bootstrapReady, client, setToken, token: activeToken } = useSession();
  const policy = useJoinPolicy();
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const [storageFailed, setStorageFailed] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const baseId = useId();

  const [code, setCode] = useState('');
  const [scope, setScope] = useState<InviteScope | null>(null);
  const [highlighted, setHighlighted] = useState(false);
  const [memberId, setMemberId] = useState('');
  const [roles, setRoles] = useState<RedeemRoleSelection>({
    prover: true,
    planner: false,
    verifier: false,
    researcher: false,
  });
  const [fieldError, setFieldError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [busy, setBusy] = useState(false);
  const [redeemed, setRedeemed] = useState<RedeemResponse | null>(null);

  useEffect(() => {
    if (!bootstrapReady || (bootstrap.github_bound && !policy.ready)) return;
    const parsed = parseInviteLocation(location.search, location.hash);
    if (!bootstrap.github_enabled && (parsed.code || parsed.scope)) {
      setScope(parsed.scope);
      setRoles((current) => ({ ...current, planner: parsed.scope === 'planner' }));
    }
    if (parsed.code) {
      if (bootstrap.github_enabled) {
        if (policy.simplified || (bootstrap.github_bound && !policy.supported && !policy.failed)) {
          clearGithubInvite();
        } else {
          setStorageFailed(!saveGithubInvite(parsed.code, parsed.scope));
        }
      } else {
        setCode(parsed.code);
      }
      // Keep credentials out of browser history and subsequent navigation.
      const query = new URLSearchParams(location.search);
      query.delete('code');
      const hash = parsed.scope ? `#invite?scope=${parsed.scope}` : '#invite';
      navigate({ pathname: location.pathname, search: query.toString(), hash }, { replace: true });
    }
    if (parsed.shouldFocus) {
      setHighlighted(true);
      const element = sectionRef.current;
      if (element) {
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        element.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      }
    }
  }, [policy.ready, policy.simplified, policy.supported, policy.failed, bootstrapReady, bootstrap.github_enabled, bootstrap.github_bound, location.pathname, location.search, location.hash, navigate]);

  useEffect(() => {
    if (
      bootstrapReady &&
      bootstrap.github_enabled &&
      (policy.simplified || (bootstrap.github_bound && policy.ready && !policy.failed && !policy.supported))
    ) {
      clearGithubInvite();
    }
  }, [bootstrapReady, bootstrap.github_enabled, bootstrap.github_bound, policy.ready, policy.simplified, policy.failed, policy.supported]);

  const toggleRole = (key: RedeemRoleKey) => {
    setRoles((current) => ({ ...current, [key]: !current[key] }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFieldError('');
    setSubmitError('');

    const trimmedCode = code.trim();
    if (!trimmedCode) {
      setSubmitError('请输入邀请码');
      return;
    }

    const trimmedMember = memberId.trim();
    if (!isValidMemberId(trimmedMember)) {
      setFieldError(MEMBER_ID_ERROR);
      return;
    }

    const pickedRoles = buildRedeemRoles(roles, scope);
    if (!pickedRoles.length) {
      setSubmitError('请至少选择一个角色');
      return;
    }

    setBusy(true);
    try {
      const result = await commands.redeemInvite(client, {
        code: trimmedCode,
        member_id: trimmedMember,
        roles: pickedRoles,
      });
      setRedeemed(result);
      setCode('');
      toast.show('个人令牌已领取，请妥善保存', { tone: 'success' });
    } catch (error) {
      setSubmitError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const tokenAlreadyConnected = Boolean(redeemed && activeToken === redeemed.token);

  const handleConnectToken = () => {
    if (!redeemed) return;
    setToken(redeemed.token);
    toast.show(`已连接成员 ${redeemed.member_id} 的令牌`, { tone: 'success' });
  };

  if (!bootstrapReady) {
    return <section id="invite" className="card join-section" aria-busy="true" />;
  }

  if (bootstrap.github_enabled) {
    const githubUnbound = githubBindingState(bootstrap) === 'unbound';
    if (policy.simplified) {
      return (
        <section
          id="invite"
          ref={sectionRef}
          className="card join-section"
          data-highlighted={highlighted ? 'true' : undefined}
          aria-labelledby={`${baseId}-title`}
          tabIndex={-1}
        >
          <h2 id={`${baseId}-title`}>GitHub 登录与个人访问令牌（PAT）</h2>
          {bootstrap.github_bound ? (
            <>
              <p>
                当前 GitHub 账号已绑定成员。可在个人中心签发 <code>pmt_</code> 个人访问令牌（PAT）用于客户端或
                MCP；如需调整角色，请联系管理员。
              </p>
              <Link className="button button-primary button-small" to="/account/tokens">
                签发个人访问令牌（PAT）
              </Link>
            </>
          ) : githubUnbound ? (
            <>
              <p>
                GitHub 已登录为 {bootstrap.github_username}，但当前成员资格暂未激活或已被移除；请联系管理员核查账号权限。
              </p>
              <Link className="button button-primary button-small" to="/account">
                查看个人中心
              </Link>
            </>
          ) : (
            <>
              <p>
                在网页端完成 GitHub 登录即可自动初始化成员身份（默认含 Prover 与 draft_verifier），随后可在个人中心签发{' '}
                <code>pmt_</code> 个人访问令牌（PAT）配置客户端与 MCP。
              </p>
              <div className="actions">
                <a className="button button-primary button-small" href={paths.githubStart()}>
                  使用 GitHub 登录
                </a>
                <Link className="button button-small button-quiet" to="/account">
                  前往个人中心
                </Link>
              </div>
            </>
          )}
        </section>
      );
    }

    return (
      <section
        id="invite"
        ref={sectionRef}
        className="card join-section"
        data-highlighted={highlighted ? 'true' : undefined}
        aria-busy={policy.loading}
        aria-labelledby={`${baseId}-title`}
        tabIndex={-1}
      >
        <h2 id={`${baseId}-title`}>使用 GitHub 身份加入团队</h2>
        {policy.failed ? (
          <div className="stack" role="alert">
            <p className="field-error">读取加入方式失败：{errorMessage(policy.error)}</p>
            <div className="actions">
              <button
                type="button"
                className="button button-quiet button-small"
                disabled={policy.loading}
                onClick={() => policy.retry()}
              >
                {policy.loading ? '正在重试…' : '重试读取加入方式'}
              </button>
            </div>
          </div>
        ) : policy.open ? (
          <p>普通身份无需邀请码，可在个人中心选择身份。新增 Planner 需高级邀请码。</p>
        ) : bootstrap.github_bound && policy.supported ? (
          <p>可在个人中心凭邀请码追加身份。</p>
        ) : bootstrap.github_bound ? (
          <p>当前 GitHub 账号已绑定成员。如需调整角色，请联系管理员。</p>
        ) : githubUnbound ? (
          <p>
            GitHub 已登录为 {bootstrap.github_username}，请在个人中心填写成员 ID 并选择角色，完成加入团队。
          </p>
        ) : (
          <p>请在个人中心登录 GitHub，填写成员 ID 并选择角色。可同时勾选 Prover 和 Verifier。</p>
        )}
        {storageFailed ? <p role="alert">浏览器无法暂存邀请码，请在个人中心手动填写原邀请码。</p> : null}
        <Link className="button button-primary button-small" to="/account">
          {bootstrap.github_bound
            ? policy.supported
              ? '在个人中心追加身份'
              : '查看个人中心'
            : githubUnbound
              ? '前往个人中心完成加入'
              : '前往个人中心加入团队'}
        </Link>
      </section>
    );
  }

  return (
    <section
      id="invite"
      ref={sectionRef}
      className="card join-section"
      data-highlighted={highlighted ? 'true' : undefined}
      aria-labelledby={`${baseId}-title`}
      tabIndex={-1}
    >
      <div className="card-head">
        <div>
          <h2 id={`${baseId}-title`}>邀请码兑换</h2>
          <p className="section-intro">
            使用管理员发放的邀请码领取一次性个人成员令牌，用于客户端配置或本浏览器会话登录。
          </p>
        </div>
        {scope === 'planner' ? (
          <Badge tone="flesh">高级邀请 · 含 Planner</Badge>
        ) : scope === 'prover' ? (
          <Badge tone="skin">普通邀请</Badge>
        ) : (
          <span className="card-meta">#invite</span>
        )}
      </div>

      <form className="stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <div className="form-grid">
          <div className="field">
            <label className="field-label" htmlFor={`${baseId}-code`}>
              邀请码
            </label>
            <input
              id={`${baseId}-code`}
              type="password"
              className="input mono-text"
              placeholder="例如 pmi_…"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              required
            />
            <span className="field-hint">支持通过 URL 参数自动填充（?code=… 或 #invite?code=…）。</span>
          </div>

          <div className="field">
            <label className="field-label" htmlFor={`${baseId}-member`}>
              成员 ID（member_id）
            </label>
            <input
              id={`${baseId}-member`}
              type="text"
              className="input mono-text"
              placeholder="例如 alice、bob_1"
              value={memberId}
              onChange={(event) => {
                setMemberId(event.target.value);
                if (fieldError) setFieldError('');
              }}
              aria-invalid={fieldError ? 'true' : undefined}
              aria-describedby={fieldError ? `${baseId}-member-err` : `${baseId}-member-hint`}
              autoComplete="username"
              spellCheck={false}
              required
            />
            {fieldError ? (
              <span id={`${baseId}-member-err`} className="field-error" role="alert">
                {fieldError}
              </span>
            ) : (
              <span id={`${baseId}-member-hint`} className="field-hint">
                {MEMBER_ID_HINT}
              </span>
            )}
          </div>

          <fieldset className="field field-wide" style={{ border: 0, margin: 0, padding: 0 }}>
            <legend className="field-label" style={{ marginBottom: 8 }}>
              申请角色（可多选）
            </legend>
            <div className="role-grid">
              {ROLE_OPTIONS.map((option) => {
                const disabled = option.key === 'planner' && scope === 'prover';
                const checked = !disabled && roles[option.key];
                return (
                  <label
                    key={option.key}
                    className="role-option"
                    data-checked={checked ? 'true' : undefined}
                    data-disabled={disabled ? 'true' : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggleRole(option.key)}
                    />
                    <span className="role-option-body">
                      <span className="role-option-name">{option.label}</span>
                      <span className="role-option-desc">
                        {disabled ? '当前普通邀请链接不包含 Planner 权限' : option.desc}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            {bootstrap.remote_verifier === false ? (
              <span className="field-hint">
                提示：当前 Host 运行在本地验证模式，普通成员通常无需勾选 Verifier 角色。
              </span>
            ) : null}
          </fieldset>
        </div>

        {submitError ? (
          <p className="field-error" role="alert">
            {submitError}
          </p>
        ) : null}

        <div className="actions">
          <button type="submit" className="button button-primary button-small" disabled={busy}>
            {busy ? '正在兑换…' : '兑换个人令牌'}
          </button>
        </div>
      </form>

      {redeemed ? (
        <div className="token-reveal" role="status" aria-labelledby={`${baseId}-token-title`}>
          <div className="token-reveal-head">
            <h3 id={`${baseId}-token-title`}>一次性个人令牌已签发</h3>
            <div className="badge-group">
              <Badge tone="flesh">{redeemed.member_id}</Badge>
              {(redeemed.roles ?? []).map((role) => (
                <Badge key={role} tone="skin">
                  {role}
                </Badge>
              ))}
              {redeemed.trusted_verifier ? <Badge tone="flesh">可信算力</Badge> : null}
            </div>
          </div>

          <p className="token-warning">
            此令牌仅展示一次，关闭或刷新页面后无法再次查看，请立即复制并妥善保存在本地凭据中。
          </p>
          {redeemed.notice ? <p className="hint">{redeemed.notice}</p> : null}

          <div className="command">
            <code aria-label="一次性个人令牌">{redeemed.token}</code>
            <CopyButton text={redeemed.token} label="个人令牌" />
          </div>

          <div className="token-actions">
            <button
              type="button"
              className="button button-primary button-small"
              onClick={handleConnectToken}
              disabled={tokenAlreadyConnected}
            >
              {tokenAlreadyConnected ? '已连接当前会话' : '立即连接此令牌'}
            </button>
            <span className="hint">
              连接后将在当前浏览器保存临时令牌，可直接查看完整监控、工作台与个人状态。
            </span>
          </div>
        </div>
      ) : null}
    </section>
  );
}
