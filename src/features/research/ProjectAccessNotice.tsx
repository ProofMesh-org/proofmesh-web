/* Public read-only access guidance for /projects (#878 / migration 0018).
 *
 * Anonymous visitors and signed-in-but-unbound GitHub accounts can browse
 * public projects. Writes stay with named project members, so the notice
 * offers the one next step that actually applies to the caller's identity
 * (sign in, finish binding, or nothing further once bound). */

import { memo } from 'react';
import { Link } from 'react-router-dom';
import { paths } from '@/api/endpoints';
import { GithubMark } from '@/components/icons';
import { githubBindingState, useSessionAccess } from '@/core/session';

export const ProjectAccessNotice = memo(function ProjectAccessNotice() {
  const session = useSessionAccess();
  const binding = githubBindingState(session.bootstrap);

  if (session.connected) {
    return (
      <section className="card project-access" aria-label="协作权限说明">
        <p className="hint">
          {session.bootstrap.github_bound ? '已绑定成员身份' : '已使用成员令牌登录'}
          ：可在网页端新建工作、绑定研究台、认领、提交交付与复核（按项目成员与角色授权）。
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
            当前可以只读浏览公开项目、工单与交付记录。完成成员绑定后即可参与协作；新建工作、绑定研究台、认领、提交交付与复核仅限项目内具名成员。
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
});
