import { Link } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { paths } from '@/api/endpoints';
import { githubBindingState, useSessionAccess } from '@/core/session';

const LOGIN_HINTS = {
  调度队列: '登录后可按指定模型查看实时调度队列与档位阻塞情况。',
  任务目录: '当前快照未包含任务明细，且此 Host 要求登录后查看任务目录。',
  贡献者排行榜: '当前 Host 要求登录后查看贡献者排行榜。',
};

export function MonitorAccess({ resource, query }: {
  resource: keyof typeof LOGIN_HINTS;
  query: { error: Error | null; loading: boolean; refresh: () => void };
}) {
  const { bootstrap, connected } = useSessionAccess();
  if (connected && query.error instanceof ApiError && query.error.status === 403) {
    return (
      <div className="auth-callout" role="status">
        <p>当前身份无权查看{resource}。</p>
        <div className="actions">
          <Link className="button button-small" to="/account">查看账户权限</Link>
          <button type="button" className="button button-small" disabled={query.loading} onClick={query.refresh}>
            重试读取{resource}
          </button>
        </div>
      </div>
    );
  }

  const unbound = githubBindingState(bootstrap) === 'unbound';
  return (
    <div className="auth-callout" role="status">
      <p>
        {unbound
          ? `GitHub 已登录为 ${bootstrap.github_username}，但尚未绑定 ProofMesh 成员身份；请先完成加入团队。`
          : LOGIN_HINTS[resource]}
      </p>
      <div className="actions">
        {unbound ? (
          <Link className="button button-primary button-small" to="/account">完成加入团队</Link>
        ) : (
          <>
            {bootstrap.github_enabled && (
              <a className="button button-primary button-small" href={paths.githubStart()}>使用 GitHub 登录</a>
            )}
            <Link className="button button-small" to="/join">{resource === '调度队列' ? '使用邀请码接入' : '前往接入页'}</Link>
          </>
        )}
      </div>
    </div>
  );
}
