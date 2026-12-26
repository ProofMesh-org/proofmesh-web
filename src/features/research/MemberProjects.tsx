/* v4 research project entry (/projects and /projects/:projectId).
 *
 * Public projects (migration 0018) are readable anonymously and by unbound
 * GitHub accounts: the catalogue, project detail, work list/detail and
 * delivery list/detail all read GET /api/v4/projects*. Private projects stay
 * hidden or 404. Write affordances (create project, member action queues) are
 * only rendered for a bound member identity; anonymous and unbound visitors get
 * a one-click GitHub login / member binding guide instead. */

import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { projectApi } from '@/api/config';
import { paths } from '@/api/endpoints';
import { HealthRecoveryCard } from '@/components/HealthRecoveryCard';
import { MemberAuthGate } from '@/components/MemberAuthGate';
import { Badge, type BadgeTone } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { isVerifierOnlyRoles } from '@/core/roles';
import { githubBindingState, useSession, type SessionValue } from '@/core/session';
import { describeResearchProjectError } from './catalog';
import { CreateProjectModal } from './CreateProjectModal';
import { ParityLabLauncher, ParityLabOverviewBanner } from './ParityLabLauncher';
import { ProjectAccessNotice } from './ProjectAccessNotice';
import { DeliveryDetailView, ProjectBrowser, WorkDetailView } from './ProjectBrowser';
import {
  ParityLabCliGuide,
  ProjectBenchAndWorkControls,
  ProjectKnowledgePanel,
} from './ProjectWorkbenchControls';
import { readProjectDetail, readProjectList, type ProjectDetail, type ProjectSummary } from './memberReads';
import { MemberQueues } from './MemberQueues';
import {
  isParityLabProject,
  PARITY_LAB_BENCH_ID,
  PARITY_LAB_NAV_LABEL,
  PARITY_LAB_PROJECT_ID,
  PARITY_LAB_TITLE,
} from './parityLab';

function canUseMemberControls(session: SessionValue): boolean {
  return session.connected && session.memberId !== null && !isVerifierOnlyRoles(session.roles);
}

function canCreateProject(session: SessionValue): boolean {
  return canUseMemberControls(session) && session.isPlanner;
}

/** Scope reads and in-memory drafts to the verified member as well as the credential. */
function credentialKey(session: SessionValue): string {
  return JSON.stringify([
    session.authEpoch,
    session.connected,
    session.memberId,
    session.bootstrap.github_bound,
    session.bootstrap.github_username,
  ]);
}

export function VisibilityBadge({ visibility }: { visibility: ProjectSummary['visibility'] }) {
  const publicProject = visibility === 'public';
  const tone: BadgeTone = publicProject ? 'skin' : 'pit';
  return (
    <Badge tone={tone} title={publicProject ? '公开项目：所有访客可只读浏览' : '私有项目：仅项目成员可见'}>
      {publicProject ? '公开 · public' : '私有 · private'}
    </Badge>
  );
}

function Failure({
  error,
  retry,
  busy,
  resource = '项目',
}: {
  error: Error;
  retry: () => void;
  busy: boolean;
  resource?: '项目' | '工单' | '交付';
}) {
  const session = useSession();
  const status = error instanceof ApiError ? error.status : null;
  const copy = describeResearchProjectError(error);
  const heading =
    status === 404
      ? `${resource}不存在或无权查看`
      : status === 401
        ? '身份鉴权失效'
        : status === 403
          ? '当前身份无权访问'
          : copy.heading;
  const detail =
    status === 404
      ? `该${resource}不存在，或所属项目为私有且当前账号不是项目成员（服务端统一返回 404，不泄露项目是否存在）。`
      : status === 401 && !session.connected
        ? '当前浏览会话已失效。请重新读取；如需参与协作，请登录 GitHub 并绑定成员身份。'
        : status === 401
          ? '当前令牌或登录会话无效或已过期，请清理令牌后重新登录，或重试校验。'
          : status === 403
            ? '当前身份缺少访问权限，请确认账号权限或切换令牌后重试。'
            : null;
  const binding = githubBindingState(session.bootstrap);
  const githubLogin = !session.connected && session.bootstrap.github_enabled && binding !== 'unbound';
  return (
    <section className="card" role="alert">
      <h2>{heading}</h2>
      {detail ? <p>{detail}</p> : null}
      <p className="hint">{errorMessage(error)}</p>
      <div className="cluster">
        <button type="button" className="button button-small" disabled={busy} onClick={retry}>
          重新读取
        </button>
        {busy && <span role="status">正在重试…</span>}
        {(status === 401 || status === 403) && session.token ? (
          <button type="button" className="button button-small button-quiet" onClick={() => session.setToken('')}>
            清理令牌
          </button>
        ) : (status === 401 || status === 403) && binding === 'unbound' ? (
          <Link className="button button-small" to="/account">完成加入团队</Link>
        ) : (status === 401 || status === 403) && githubLogin ? (
          <a className="button button-small" href={paths.githubStart()}>
            使用 GitHub 登录
          </a>
        ) : (status === 401 || status === 403) && !session.connected ? (
          <Link className="button button-small" to="/join">查看接入指南</Link>
        ) : status === 401 || status === 403 ? (
          <Link className="button button-small" to="/account">前往个人中心</Link>
        ) : null}
      </div>
    </section>
  );
}

function ProjectListDirectory() {
  const session = useSession();
  const [history, setHistory] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const after = history.at(-1);
  const query = useQuery({
    key: JSON.stringify(['project-list', after ?? null, credentialKey(session)]),
    fetcher: (signal) => readProjectList(session.client, signal, after),
  });
  const next = query.data?.next_after;
  const canCreate = canCreateProject(session);
  const parityLabInPage = query.data?.items.some((project) => project.project_id === PARITY_LAB_PROJECT_ID) ?? false;
  const showParityLabEntry = !after && Boolean(query.data) && !parityLabInPage;

  return (
    <div className="section">
      <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stack" data-gap="xs">
          <h1>研究项目</h1>
          <p className="hint">
            公开项目对匿名访客与未绑定 GitHub 账号开放只读浏览；私有项目仅其成员可见。写操作仅限项目内具名成员。
          </p>
        </div>
        {canCreate ? (
          <div className="cluster">
            <button type="button" className="button button-small button-primary" onClick={() => setCreateOpen(true)}>
              新建项目
            </button>
          </div>
        ) : null}
      </div>
      <ProjectAccessNotice />
      {notice ? <p role="status" className="hint">{notice}</p> : null}
      {query.error ? (
        <Failure error={query.error} retry={query.refresh} busy={query.loading} />
      ) : !query.data ? (
        <p role="status">正在读取项目目录…</p>
      ) : (
        <>
          {query.data.items.length === 0 && (
            <section className="card">
              <h2>{after ? '本页无项目' : '当前没有可见的研究项目'}</h2>
              <p className="hint">
                {session.connected
                  ? '公开项目与你所属的私有项目会在此列出。'
                  : session.bootstrap.github_enabled
                    ? '公开项目会在此列出；私有项目仅对项目成员显示。也可以登录 GitHub 并绑定成员身份后查看成员可见项目。'
                    : '公开项目会在此列出；私有项目仅对项目成员显示。也可以在个人中心使用成员令牌登录后查看成员可见项目。'}
              </p>
            </section>
          )}
          <div className="stack" data-gap="sm">
            {showParityLabEntry ? (
              <article className="card" aria-label="Parity-Lab 1218 固定研究台入口">
                <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <h2>
                    <Link to={`/projects/${PARITY_LAB_PROJECT_ID}`}>{PARITY_LAB_TITLE}</Link>
                  </h2>
                  <Badge tone="muted">固定研究台</Badge>
                </div>
                <p className="hint">
                  尚未出现在项目目录时，从这里进入启动与检查；初始化后会作为普通项目出现在列表中。
                </p>
              </article>
            ) : null}
            {query.data.items.map((project) => (
              <article className="card member-project-card" key={project.project_id}>
                <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <h2>
                    <Link to={'/projects/' + encodeURIComponent(project.project_id)}>{project.title}</Link>
                  </h2>
                  <VisibilityBadge visibility={project.visibility} />
                </div>
                <p>
                  项目 ID <code>{project.project_id}</code> · 所有者 {project.owner_id}
                </p>
                <p className="hint">
                  {project.visibility === 'public'
                    ? '公开项目：所有访客可只读浏览工单与交付。'
                    : '私有项目：仅项目成员可见。'}
                </p>
              </article>
            ))}
          </div>
          <div className="cluster">
            {after && (
              <button
                type="button"
                className="button button-small"
                disabled={query.loading}
                onClick={() => setHistory(history.slice(0, -1))}
              >
                上一页
              </button>
            )}
            {next && (
              <button
                type="button"
                className="button button-small"
                disabled={query.loading}
                onClick={() => setHistory([...history, next])}
              >
                下一页
              </button>
            )}
          </div>
        </>
      )}
      {canCreate ? (
        <CreateProjectModal
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => {
            // A catalogue read started before creation can still return the old list.
            // Refresh it instead of patching a partial page that the response would replace.
            if (query.loading || !query.data || query.error || after || next) {
              if (after) setHistory([]);
              else query.refresh();
            } else {
              query.mutate((current) => ({
                items: [
                  ...(current?.items ?? []).filter((item) => item.project_id !== created.project_id),
                  created,
                ].sort((a, b) => (a.project_id < b.project_id ? -1 : a.project_id > b.project_id ? 1 : 0)),
                next_after: current?.next_after ?? null,
              }));
            }
            setNotice(`已创建项目 ${created.title}（${created.visibility === 'public' ? '公开' : '私有'}）。`);
          }}
        />
      ) : null}
    </div>
  );
}

function ProjectDetailDirectory({ projectId }: { projectId: string }) {
  const session = useSession();
  const [refreshToken, setRefreshToken] = useState(0);
  const parityLab = isParityLabProject(projectId);
  const query = useQuery<ProjectDetail | null>({
    key: JSON.stringify(['project-detail', projectId, credentialKey(session)]),
    fetcher: (signal) => readProjectDetail(session.client, signal, projectId),
  });
  const project = query.data;
  const identityUnverified = session.connected && (session.healthLoading || session.healthError !== null);
  // Keep drafts mounted during a same-member retry. Only a tab return needs
  // to conceal them while health is pending, not every foreground poll.
  const [returning, setReturning] = useState(false);
  useEffect(() => {
    if (!session.connected) return;
    const onVisible = () => { if (!document.hidden) setReturning(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [session.connected]);
  useEffect(() => {
    if (!session.healthLoading) setReturning(false);
  }, [session.healthLoading, returning]);
  const conceal = Boolean(session.healthError) || (returning && session.healthLoading);
  // Refresh in place, but discard the last good response on access loss.
  // A later network error must never bring a denied project back on screen.
  const denied = query.error instanceof ApiError && [401, 403, 404].includes(query.error.status);
  const stale = Boolean(project && query.error && !denied);
  const { mutate } = query;
  useEffect(() => {
    if (denied && project) mutate(null);
  }, [denied, project, mutate]);
  const isParityNotFound = parityLab && query.error instanceof ApiError && query.error.status === 404;
  const hasParityBench = project?.benches.some((bench) => bench.bench_id === PARITY_LAB_BENCH_ID) ?? false;

  useEffect(() => {
    if (parityLab) {
      document.title = `${project?.title ?? PARITY_LAB_TITLE} · ProofMesh`;
    } else if (project) {
      document.title = `${project.title} · 研究项目 · ProofMesh`;
    }
  }, [parityLab, project]);

  const reloadAll = () => {
    query.refresh();
    setRefreshToken((count) => count + 1);
  };

  return (
    <div className="section">
      <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <h1>{parityLab ? PARITY_LAB_NAV_LABEL : '研究项目'}</h1>
        <div className="cluster">
          <Link className="button button-small" to="/workbench">工作台</Link>
          <Link className="button button-small" to="/projects">全部项目</Link>
        </div>
      </div>
      <ProjectAccessNotice />
      {session.healthError ? <HealthRecoveryCard /> : null}
      {isParityNotFound ? (
        <ParityLabLauncher
          mode="not-created"
          onLaunched={reloadAll}
          onRecheck={query.refresh}
          rechecking={query.loading}
        />
      ) : query.error && !stale ? (
        <Failure error={query.error} retry={query.refresh} busy={query.loading} />
      ) : !project ? (
        <p role="status">正在读取项目目录…</p>
      ) : (
        <div className="stack" data-gap="md" style={conceal ? { visibility: 'hidden' } : undefined}>
          {stale && query.error ? (
            <div className="stack">
              <p>项目刷新失败，以下为上次读取的数据。已保留草稿，请重新读取后再发布。</p>
              <Failure error={query.error} retry={query.refresh} busy={query.loading} />
            </div>
          ) : null}
          {parityLab ? <ParityLabOverviewBanner /> : null}
          {parityLab && !hasParityBench && !stale ? (
            <ParityLabLauncher
              mode="missing-bench"
              ownerId={project.owner_id}
              onLaunched={reloadAll}
            />
          ) : null}
          <article className="card member-summary">
            <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <h2>{project.title}</h2>
              <VisibilityBadge visibility={project.visibility} />
            </div>
            <p>
              项目 ID <code>{project.project_id}</code> · 所有者 {project.owner_id}
            </p>
            <p className="hint">
              {project.visibility === 'public'
                ? '公开项目：匿名访客与未绑定 GitHub 账号均可只读浏览本页的工单与交付记录。'
                : '私有项目：仅项目成员可见；非成员访问返回 404。'}
            </p>
            <h3>已绑定研究台</h3>
            {project.benches.length === 0 ? (
              <p>尚未绑定研究台。</p>
            ) : (
              <ul>
                {project.benches.map((bench) => (
                  <li key={bench.bench_id}>
                    {bench.bench_id}
                    {bench.revision !== undefined ? ` · 修订 ${bench.revision}` : ''}
                    {' '}· {bench.manifest_version} · {bench.enabled ? '已启用' : '已停用'}
                  </li>
                ))}
              </ul>
            )}
            {canUseMemberControls(session) ? (
              <p className="hint">
                绑定研究台、新建工作、认领、提交交付与复核仅限项目内具名成员与对应角色。
              </p>
            ) : null}
          </article>
          <ProjectBenchAndWorkControls project={project} onMutated={reloadAll} stale={stale || identityUnverified} />
          {canUseMemberControls(session) ? (
            <MemberQueues projectId={project.project_id} refreshToken={refreshToken} />
          ) : null}
          <ProjectBrowser projectId={project.project_id} refreshToken={refreshToken} />
          {parityLab ? <ProjectKnowledgePanel projectId={project.project_id} stale={stale || identityUnverified} /> : null}
          {parityLab || hasParityBench ? <ParityLabCliGuide projectId={project.project_id} /> : null}
        </div>
      )}
    </div>
  );
}

function ProjectResourceDetail({
  projectId,
  workId,
  deliveryId,
}: {
  projectId: string;
  workId?: string;
  deliveryId?: string;
}) {
  const { state } = useLocation();
  const session = useSession();
  const parityLab = isParityLabProject(projectId);
  const projectQuery = useQuery<ProjectDetail>({
    key: JSON.stringify(['project-detail', projectId, credentialKey(session)]),
    fetcher: (signal) => readProjectDetail(session.client, signal, projectId),
  });
  const project = projectQuery.data;
  useEffect(() => {
    if (parityLab) {
      document.title = `${project?.title ?? PARITY_LAB_TITLE} · ProofMesh`;
    } else if (project) {
      document.title = `${project.title} · 研究项目 · ProofMesh`;
    }
  }, [parityLab, project]);
  return (
    <div className="section">
      <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stack" data-gap="xs">
          <h1>{parityLab ? PARITY_LAB_NAV_LABEL : '研究项目'}</h1>
          {project ? (
            <p className="hint">
              <Link state={state} to={`/projects/${encodeURIComponent(project.project_id)}`}>{project.title}</Link>
              {' '}<VisibilityBadge visibility={project.visibility} />
            </p>
          ) : null}
        </div>
        <div className="cluster">
          <Link className="button button-small" to="/projects">全部项目</Link>
          <Link className="button button-small" state={state} to={`/projects/${encodeURIComponent(projectId)}`}>
            {parityLab ? `返回 ${PARITY_LAB_NAV_LABEL}` : '返回项目'}
          </Link>
        </div>
      </div>
      <ProjectAccessNotice />
      {projectQuery.error ? (
        <Failure error={projectQuery.error} retry={projectQuery.refresh} busy={projectQuery.loading} />
      ) : !project ? (
        <p role="status">正在读取项目目录…</p>
      ) : workId ? (
        <WorkDetailView projectId={projectId} workId={workId} />
      ) : (
        <DeliveryDetailView projectId={projectId} deliveryId={deliveryId ?? ''} />
      )}
    </div>
  );
}

/** v4 project browser: public read-only first; member actions only when bound. */
export function MemberProjects() {
  const session = useSession();
  const { projectId, workId, deliveryId } = useParams<{
    projectId?: string;
    workId?: string;
    deliveryId?: string;
  }>();
  useEffect(() => {
    document.title = '研究项目 · ProofMesh';
  }, [projectId, workId, deliveryId]);
  const verifierOnly = session.connected && isVerifierOnlyRoles(session.roles);
  const key = credentialKey(session);

  if (!session.bootstrapReady) {
    return (
      <div className="section">
        <h1>研究项目</h1>
        <p role="status">正在读取项目目录…</p>
      </div>
    );
  }
  if (projectApi(session.bootstrap) === 'disabled') {
    return (
      <div className="section">
        <h1>研究项目</h1>
        <p role="status">当前站点未启用研究项目。</p>
      </div>
    );
  }
  if (session.connected && !session.rolesReady) {
    return (
      <div className="section">
        <h1>研究项目</h1>
        {session.healthError ? <HealthRecoveryCard /> : <p role="status">正在校验身份…</p>}
      </div>
    );
  }
  if (verifierOnly) {
    return (
      <div className="section">
        <h1>研究项目</h1>
        <MemberAuthGate verifierOnly surfaceLabel="研究项目" />
      </div>
    );
  }
  if (projectId && workId) {
    return <ProjectResourceDetail key={JSON.stringify([key, projectId, 'work', workId])} projectId={projectId} workId={workId} />;
  }
  if (projectId && deliveryId) {
    return <ProjectResourceDetail key={JSON.stringify([key, projectId, 'delivery', deliveryId])} projectId={projectId} deliveryId={deliveryId} />;
  }
  if (projectId) {
    return <ProjectDetailDirectory key={JSON.stringify([key, projectId])} projectId={projectId} />;
  }
  return <ProjectListDirectory key={key} />;
}
