/* Public read-only access guidance for /projects (#878 / migration 0018).
 *
 * Anonymous visitors and signed-in-but-unbound GitHub accounts can browse
 * public projects. Writes stay with named project members, so the notice
 * offers the one next step that actually applies to the caller's identity
 * (sign in, request a member role, or nothing further once authorized). */

import { Link } from 'react-router-dom';
import { paths } from '@/api/endpoints';
import { GithubMark } from '@/components/icons';
import { githubBindingState, useSession } from '@/core/session';

export function ProjectAccessNotice() {
  const session = useSession();
  const binding = githubBindingState(session.bootstrap);

  if (session.connected) {
    return (
      <section className="card project-access" aria-label="协作权限说明">
        <p className="hint">
          {session.bootstrap.github_bound ? '已绑定成员身份' : '已使用成员令牌登录'}
          ：公开项目对所有访客只读开放；新建工作、绑定研究台、认领、提交交付与复核仅限项目内具名成员及对应角色，网页端只展示读取结果。
        </p>
      </section>
    );
  }

  if (binding === 'unbound') {
    return (
      <section className="card project-access" aria-label="公开只读说明">
        <div className="stack" data-gap="xs">
          <h2>GitHub 已登录，尚未绑定 ProofMesh 成员身份</h2>
          <p className="hint">
            当前可以只读浏览公开项目、工单与交付记录。请联系管理员授权成员角色后参与协作。新建工作、绑定研究台、认领、提交交付与复核仅限项目内具名成员。
          </p>
        </div>
        <div className="cluster">
          <Link className="button button-primary button-small" to="/account">
            联系管理员授权
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className="card project-access" aria-label="公开只读说明">
      <div className="stack" data-gap="xs">
        <h2>公开只读浏览</h2>
        <p className="hint">
          {session.bootstrap.github_enabled
            ? '无需登录即可浏览公开项目、工单与交付记录；私有项目仅其成员可见。新建工作、绑定研究台、认领、提交交付与复核需 GitHub 登录并绑定成员身份。'
            : '无需登录即可浏览公开项目、工单与交付记录；私有项目仅其成员可见。新建工作、绑定研究台、认领、提交交付与复核需使用成员令牌登录。'}
        </p>
      </div>
      <div className="cluster">
        {session.bootstrap.github_enabled ? (
          <a className="button button-primary button-small" href={paths.githubStart()}>
            <GithubMark />
            <span>使用 GitHub 登录</span>
          </a>
        ) : (
          <>
            <Link className="button button-primary button-small" to="/account">
              令牌登录
            </Link>
            <Link className="button button-small" to="/join">
              查看接入指南
            </Link>
          </>
        )}
      </div>
    </section>
  );
}
