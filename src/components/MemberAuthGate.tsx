/* Quiet authentication gate shared by member surfaces (workbench, private projects). */

import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { paths } from '@/api/endpoints';
import { GithubMark } from '@/components/icons';
import { githubBindingState, useSession } from '@/core/session';

export interface MemberAuthGateProps {
  verifierOnly?: boolean;
  /** Human-readable surface label shown in headings and copy. */
  surfaceLabel?: string;
}

export function MemberAuthGate({
  verifierOnly = false,
  surfaceLabel = '证明工作台',
}: MemberAuthGateProps) {
  const { bootstrap, setToken, memberId } = useSession();
  const [draft, setDraft] = useState('');

  if (verifierOnly) {
    return (
      <section className="card wb-gate" aria-label="权限提示">
        <div className="stack" data-gap="sm">
          <h2>当前身份无权访问{surfaceLabel}</h2>
          <p className="hint">
            账号 <strong>{memberId ?? 'verifier'}</strong> 仅持有验证节点（verifier）角色，仅限访问 Worker 端点。如需浏览或协作证明任务，请切换为 Prover、Planner 或管理员凭据。
          </p>
        </div>
        <div className="cluster">
          <Link className="button button-small" to="/monitor">
            前往集群监控
          </Link>
          <button type="button" className="button button-small button-quiet" onClick={() => setToken('')}>
            清除当前令牌
          </button>
        </div>
      </section>
    );
  }

  if (githubBindingState(bootstrap) === 'unbound') {
    return (
      <section className="card wb-gate" aria-label="工作台身份绑定引导">
        <div className="stack" data-gap="sm">
          <h2>完成绑定后进入{surfaceLabel}</h2>
          <p className="hint">
            GitHub 已登录为 <strong>{bootstrap.github_username}</strong>，但尚未绑定 ProofMesh 成员身份。请在个人中心完成加入团队后再继续操作。
          </p>
        </div>
        <div className="cluster">
          <Link className="button button-primary button-small" to="/account">
            完成加入团队
          </Link>
        </div>
      </section>
    );
  }

  const submitToken = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    setToken(trimmed);
    setDraft('');
  };

  return (
    <section className="card wb-gate" aria-label="工作台登录引导">
      <div className="stack" data-gap="sm">
        <h2>登录后进入{surfaceLabel}</h2>
        <p className="hint">
          当前 Host 未开放匿名只读工作台。请通过 GitHub 登录并绑定成员身份，或输入成员访问令牌以查看任务目录、证明树与协同面板。
        </p>
      </div>

      {bootstrap.github_enabled ? (
        <div className="cluster">
          <a className="button button-primary button-small" href={paths.githubStart()}>
            <GithubMark />
            <span>使用 GitHub 登录</span>
          </a>
          <Link className="button button-small button-quiet" to="/account">
            查看账号绑定
          </Link>
        </div>
      ) : (
        <form className="wb-gate-form" onSubmit={submitToken} autoComplete="off">
          <div className="field">
            <label className="field-label" htmlFor="wb-gate-token">
              成员访问令牌
            </label>
            <input
              id="wb-gate-token"
              type="password"
              className="input"
              placeholder="输入 Bearer 令牌…"
              autoComplete="off"
              required
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <span className="field-hint">令牌仅暂存于本机浏览器，用于向当前 Host 发起身份鉴权。</span>
          </div>
          <div className="cluster">
            <button type="submit" className="button button-primary button-small">
              令牌登录
            </button>
            <Link className="button button-small button-quiet" to="/">
              返回首页
            </Link>
          </div>
        </form>
      )}
    </section>
  );
}
