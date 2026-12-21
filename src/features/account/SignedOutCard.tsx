import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { paths } from '@/api/endpoints';
import { GithubMark } from '@/components/icons';

export function GithubSignInCard() {
  return (
    <section className="card account-signin-card" aria-label="GitHub 登录">
      <h2>登录个人中心</h2>
      <p className="muted">尚未登录，或 GitHub 会话已过期。登录后可查看成员角色、积分来源、在线节点，并签发个人访问令牌（PAT）。</p>
      <div className="actions">
        <a className="button button-primary button-small" href={paths.githubStart()}>
          <GithubMark />
          <span>使用 GitHub 登录</span>
        </a>
        <Link className="button button-small button-quiet" to="/">
          返回首页
        </Link>
      </div>
    </section>
  );
}

export function TokenSignInCard({ onConnect }: { onConnect: (token: string) => void }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const inputId = useId();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draft.trim();
    setDraft('');
    if (!trimmed) {
      setError('请输入有效的成员令牌。');
      return;
    }
    setError('');
    onConnect(trimmed);
  };

  return (
    <section className="card account-signin-card" aria-label="成员令牌登录">
      <h2>成员令牌登录</h2>
      <p className="muted">此 Host 未开启 GitHub 登录。请输入成员令牌以管理在线 Prover 节点，或在页头点击「令牌登录」。</p>
      <form className="account-inline-form" onSubmit={submit} autoComplete="off">
        <div className="field">
          <label className="field-label" htmlFor={inputId}>
            成员令牌
          </label>
          <div className="account-token-input-row">
            <input
              id={inputId}
              className="input"
              type="password"
              name="member-token"
              placeholder="输入成员令牌"
              autoComplete="off"
              spellCheck={false}
              required
              aria-invalid={error ? 'true' : undefined}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                if (error) setError('');
              }}
            />
            <button type="submit" className="button button-primary button-small">
              连接令牌
            </button>
          </div>
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </form>
      <div className="actions">
        <Link className="button button-small button-quiet" to="/">
          返回首页
        </Link>
      </div>
    </section>
  );
}

export function AccountErrorCard({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <section className="card empty-state" role="alert">
      <p>暂时无法读取账号信息：{errorMessage(error)}</p>
      <div className="actions">
        <button type="button" className="button button-small" onClick={onRetry}>
          重试
        </button>
        <Link className="button button-small button-quiet" to="/">
          返回首页
        </Link>
      </div>
    </section>
  );
}
