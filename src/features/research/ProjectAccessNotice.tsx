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
import { githubBindingState, useSession } from '@/core/session';
import type { ProjectSummary } from './memberReads';
import { canCreateProject, canPlanProject, canUseMemberControls } from './projectAccess';

export const ProjectAccessNotice = memo(function ProjectAccessNotice({ project }: { project?: ProjectSummary | null }) {
  const session = useSession();
  const binding = githubBindingState(session.bootstrap);

  if (session.connected) {
    const named = canUseMemberControls(session);
    const owner = named && session.memberId === project?.owner_id;
    return (
      <section className="card project-access" aria-label="协作权限说明">
        {!named ? (
          <p className="hint">当前凭据没有具名成员 ID。请在<Link to="/account">个人中心</Link>切换到具名成员身份。</p>
        ) : (
          <>
            <p>
              当前成员 <code>{session.memberId}</code>
              {owner ? ' · 项目所有者' : ''}
              {canPlanProject(session) ? ' · 有规划权限' : ' · 无规划权限，待复核交付仅可查看'}
            </p>
            {project?.visibility === 'public' && !owner ? (
              <p className="hint">
                公开项目允许阅读，尚不能确认你是否为项目成员。请向所有者 <code>{project.owner_id}</code> 提供项目 ID <code>{project.project_id}</code> 和你的成员 ID，确认协作权限。
              </p>
            ) : null}
            {project === undefined && <p className="hint">新建项目需要规划权限。站点成员需加入项目后才能参与写入。</p>}
            {canPlanProject(session) && !canCreateProject(session) ? (
              <p className="hint">站点已关闭规划者新建项目和发布工单的权限。已有项目中的合法复核和交付仍可继续。</p>
            ) : null}
          </>
        )}
      </section>
    );
  }

  if (binding === 'unbound') {
    return (
      <section className="card project-access" aria-label="公开只读说明">
        <div className="stack" data-gap="xs">
          <h2>GitHub 已登录，尚未绑定 ProofMesh 成员身份</h2>
          <p className="hint">
            当前可以只读浏览公开项目、工单与交付记录。绑定站点成员后，还需加入相应项目才能写入。只有具备规划权限的非作者成员可复核。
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
          无需登录即可浏览公开项目、工单与交付。只有具名项目成员才能写入。
          {session.bootstrap.github_enabled ? '参与协作请先登录 GitHub 并绑定成员身份。' : '参与协作请先使用成员令牌登录。'}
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
