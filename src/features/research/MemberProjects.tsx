/* v4 research project entry (/projects and /projects/:projectId).
 *
 * Public projects (migration 0018) are readable anonymously and by unbound
 * GitHub accounts: the catalogue, project detail, work list/detail and
 * delivery list/detail all read GET /api/v4/projects*. Private projects stay
 * hidden or 404. Write affordances (create project, member action queues) are
 * only rendered for a bound member identity; anonymous and unbound visitors get
 * a one-click GitHub login / member binding guide instead. */

import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { isProofMirror } from '@/core/taskCatalogue';
import { projectApi } from '@/api/config';
import { paths } from '@/api/endpoints';
import { HealthRecoveryCard } from '@/components/HealthRecoveryCard';
import { MemberAuthGate } from '@/components/MemberAuthGate';
import { Badge, type BadgeTone } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { isVerifierOnlyRoles } from '@/core/roles';
import { githubBindingState, useSession } from '@/core/session';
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
import { canCreateProject, canUseMemberControls, researchReaderKey } from './projectAccess';
import { useResearchDetail, useResearchIdentity } from './researchDetail';
import { ResearchFinder, useResearchBackLabel, useResearchList, useResearchOrigin } from './researchLists';
import {
  isParityLabProject,
  PARITY_LAB_BENCH_ID,
  PARITY_LAB_NAV_LABEL,
  PARITY_LAB_PROJECT_ID,
  PARITY_LAB_TITLE,
} from './parityLab';

export function VisibilityBadge({ visibility }: { visibility: ProjectSummary['visibility'] }) {
  const publicProject = visibility === 'public';
  const tone: BadgeTone = publicProject ? 'skin' : 'pit';
  return (
    <Badge tone={tone} title={publicProject ? '公开项目：所有访客可只读浏览' : '私有项目：仅项目成员可见'}>
      {publicProject ? '公开' : '私有'}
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
      {status !== 404 && <p className="hint">{errorMessage(error)}</p>}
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

function projectPath(id: string) {
  return '/projects/' + encodeURIComponent(id);
}

function ProjectListDirectory() {
  const session = useSession();
  const list = useResearchList('项目');
  const { history, setHistory, state } = list;
  const { conceal, unverified } = useResearchIdentity();
  const [createOpen, setCreateOpen] = useState(false);
  const [receipt, setReceipt] = useState<{ project: ProjectSummary; count: number } | null>(null);
  const enterRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (receipt) enterRef.current?.focus();
  }, [receipt]);
  const after = history.at(-1);
  const query = useQuery({
    key: JSON.stringify(['project-list', after ?? null, researchReaderKey(session)]),
    fetcher: (signal) => readProjectList(session.client, signal, after),
  });
  const next = query.data?.next_after;
  const canCreate = canCreateProject(session);
  const [showMirrors, setShowMirrors] = useState(false);
  const hasMirrors = query.data?.items.some((project) => isProofMirror(project.project_id)) ?? false;
  const experiments = query.data?.items.filter((project) => showMirrors || !isProofMirror(project.project_id)) ?? [];
  const parityLabInPage = experiments.some((project) => project.project_id === PARITY_LAB_PROJECT_ID);
  const showParityLabEntry = !after && !list.text.trim() && Boolean(query.data) && !parityLabInPage;
  const projects = experiments.filter((project) => list.matches(project.title, project.project_id));

  return (
    <div className="section research-directory">
      <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stack" data-gap="xs">
          <h1>研究项目</h1>
          <p className="hint">
            这里展示实验研究台的项目、工单与交付。Lean 形式化证明请前往
            <Link to="/workbench">证明工作台按专题选题</Link>。
          </p>
          <p className="hint">
            公开项目对匿名访客与未绑定 GitHub 账号开放只读浏览；私有项目仅其成员可见。写操作仅限项目内具名成员。
          </p>
        </div>
        {canCreate ? (
          <div className="cluster">
            <button type="button" className="button button-small button-primary" disabled={unverified || session.hostMaintenance} onClick={() => setCreateOpen(true)}>
              新建项目
            </button>
          </div>
        ) : null}
      </div>
      <ProjectAccessNotice />
      {session.healthError && !createOpen && <HealthRecoveryCard />}
      <div className="stack" data-gap="md" style={conceal ? { visibility: 'hidden' } : undefined}>
        {receipt && (
          <section className="card project-receipt" role="status" aria-label="项目创建回执">
            <p>已创建项目 {receipt.project.title}（{receipt.project.visibility === 'public' ? '公开' : '私有'}）。</p>
            <p className="hint">
              项目 ID <Link state={state} to={projectPath(receipt.project.project_id)}>{receipt.project.project_id}</Link>
              {' '}· 所有者 {receipt.project.owner_id}
            </p>
            <p className="hint">{receipt.count
              ? '已随项目提交 ' + receipt.count + ' 位协作成员。请确认独立复核人具备规划权限。'
              : '当前仅你一人。你的交付缺少独立复核人。'}</p>
            <p className="hint">进入项目后，先绑定研究台，再发布工单。</p>
            <Link ref={enterRef} className="button button-small button-primary" state={state} to={projectPath(receipt.project.project_id)}>进入项目</Link>
          </section>
        )}
        <ResearchFinder kind="项目" list={list} path={projectPath} />
        {query.error ? (
          <Failure error={query.error} retry={query.refresh} busy={query.loading} />
        ) : !query.data ? (
          <p role="status">正在读取项目目录…</p>
        ) : (
          <>
            {hasMirrors && (
              <label className="cluster">
                <input type="checkbox" checked={showMirrors} onChange={(event) => setShowMirrors(event.target.checked)} />
                显示旧专题项目，查阅历史工单和在途交付
              </label>
            )}
            {experiments.length === 0 && (
              <section className="card">
                <h2>{after || next || hasMirrors ? '本页无可见实验项目' : '当前没有可见的研究项目'}</h2>
                <p className="hint">
                  {session.connected
                    ? '公开项目与你所属的私有项目会在此列出。'
                    : session.bootstrap.github_enabled
                      ? '公开项目会在此列出；私有项目仅对项目成员显示。也可以登录 GitHub 并绑定成员身份后查看成员可见项目。'
                      : '公开项目会在此列出；私有项目仅对项目成员显示。也可以在个人中心使用成员令牌登录后查看成员可见项目。'}
                </p>
              </section>
            )}
            {list.text.trim() && experiments.length > 0 && (
              <p role="status" className="hint">{projects.length ? '本页匹配 ' + projects.length + ' 个项目' : '本页没有匹配的项目。可清除筛选或翻页继续查找。'}</p>
            )}
            <div className="stack" data-gap="sm" {...list.listProps}>
              {showParityLabEntry ? (
                <article className="card" aria-label="Parity-Lab 1218 固定研究台入口">
                  <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <h2>
                      <Link state={state} to={projectPath(PARITY_LAB_PROJECT_ID)}>{PARITY_LAB_TITLE}</Link>
                    </h2>
                    <Badge tone="muted">固定研究台</Badge>
                  </div>
                  <p className="hint">
                    查看专属研究台及当前身份能访问的项目。此入口不代表项目已公开或可创建。
                  </p>
                </article>
              ) : null}
              {projects.map((project) => (
                <article className="card member-project-card" key={project.project_id}>
                  <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <h2>
                      <Link state={state} to={projectPath(project.project_id)}>{project.title}</Link>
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
          </>
        )}
        {(after || next) && (
          <div className="cluster" aria-label="项目目录翻页">
            <span className="hint" aria-live="polite">第 {history.length + 1} 页</span>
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
            {next && !query.error && (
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
        )}
      </div>
      {(canCreate || createOpen) && (
        <CreateProjectModal
          conceal={conceal}
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          onCreated={(created, count) => {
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
            setReceipt({ project: created, count });
          }}
        />
      )}
    </div>
  );
}

function ProjectDetailDirectory({ projectId }: { projectId: string }) {
  const session = useSession();
  const state = useResearchOrigin();
  const [refreshToken, setRefreshToken] = useState(0);
  const parityLab = isParityLabProject(projectId);
  const query = useResearchDetail<ProjectDetail>({
    key: JSON.stringify(['project-detail', projectId, researchReaderKey(session)]),
    fetcher: (signal) => readProjectDetail(session.client, signal, projectId),
  });
  const project = query.data;
  const { conceal, unverified } = useResearchIdentity();
  const stale = Boolean(project && query.error);
  const blocked = stale || query.loading || unverified;
  const isParityNotFound = parityLab && query.error instanceof ApiError && query.error.status === 404;
  const hasParityBench = project?.benches.some((bench) => bench.bench_id === PARITY_LAB_BENCH_ID) ?? false;

  useEffect(() => {
    if (parityLab) {
      document.title = `${project?.title ?? PARITY_LAB_TITLE} · ProofMesh`;
    } else document.title = project ? `${project.title} · 研究项目 · ProofMesh` : '研究项目 · ProofMesh';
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
          <Link className="button button-small" state={state} to="/projects">全部项目</Link>
        </div>
      </div>
      <ProjectAccessNotice project={conceal ? null : project} />
      {session.healthError ? <HealthRecoveryCard /> : null}
      {isParityNotFound ? (
        <ParityLabLauncher
          mode="not-created"
          resourceMissing={query.error instanceof ApiError && query.error.message === 'project_resource_not_found'}
          onLaunched={reloadAll}
          onRecheck={query.refresh}
          rechecking={query.loading || unverified}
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
              onRecheck={query.refresh}
              rechecking={query.loading || unverified}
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
          </article>
          <ProjectBenchAndWorkControls project={project} onMutated={reloadAll} stale={blocked} />
          {canUseMemberControls(session) ? (
            <MemberQueues projectId={project.project_id} refreshToken={refreshToken} />
          ) : null}
          <ProjectBrowser projectId={project.project_id} refreshToken={refreshToken} />
          {parityLab ? <ProjectKnowledgePanel projectId={project.project_id} stale={blocked} /> : null}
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
  const state = useResearchOrigin();
  const session = useSession();
  const source = useResearchBackLabel(projectId);
  const parityLab = isParityLabProject(projectId);
  const { conceal, unverified } = useResearchIdentity();
  const projectQuery = useResearchDetail<ProjectDetail>({
    key: JSON.stringify(['project-detail', projectId, researchReaderKey(session)]),
    fetcher: (signal) => readProjectDetail(session.client, signal, projectId),
  });
  const project = projectQuery.data;
  const blocked = unverified || !project || projectQuery.loading || Boolean(projectQuery.error);
  useEffect(() => {
    if (parityLab) {
      document.title = `${project?.title ?? PARITY_LAB_TITLE} · ProofMesh`;
    } else document.title = project ? `${project.title} · 研究项目 · ProofMesh` : '研究项目 · ProofMesh';
  }, [parityLab, project]);
  return (
    <div className="section">
      <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stack" data-gap="xs">
          <h1>{parityLab ? PARITY_LAB_NAV_LABEL : '研究项目'}</h1>
          {project && !conceal ? (
            <p className="hint">
              <Link state={state} to={`/projects/${encodeURIComponent(project.project_id)}`}>{project.title}</Link>
              {' '}<VisibilityBadge visibility={project.visibility} />
            </p>
          ) : null}
        </div>
        <div className="cluster">
          <Link className="button button-small" state={state} to="/projects">全部项目</Link>
          {project && !conceal && source && <span className="hint" id="project-list-source">{source}</span>}
          <Link className="button button-small" state={state} to={projectPath(projectId)}
            aria-describedby={project && !conceal && source ? 'project-list-source' : undefined}>
            {parityLab ? `返回 ${PARITY_LAB_NAV_LABEL}` : '返回项目'}
          </Link>
        </div>
      </div>
      <ProjectAccessNotice project={conceal ? null : project} />
      {session.healthError && <HealthRecoveryCard />}
      {projectQuery.error && (
        <Failure error={projectQuery.error} retry={projectQuery.refresh} busy={projectQuery.loading} />
      )}
      {!project && !projectQuery.error && <p role="status">正在读取项目目录…</p>}
      {(project || !projectQuery.error) && (
        <div style={conceal ? { visibility: 'hidden' } : undefined}>
          {projectQuery.error && <p role="status">项目刷新失败。已保留当前输入，重新读取成功前暂停写入。</p>}
          {workId ? (
            <WorkDetailView projectId={projectId} workId={workId} stale={blocked} />
          ) : (
            <DeliveryDetailView projectId={projectId} deliveryId={deliveryId ?? ''} stale={blocked} />
          )}
        </div>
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
  const key = researchReaderKey(session);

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
