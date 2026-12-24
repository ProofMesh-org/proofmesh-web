/* #725 1B research project entry.
 *
 * The host catalogue is the single source of truth for approved project/task
 * associations. This page only reads it; following is a browser-local
 * preference and never starts a model call, claim or background loop.
 */

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { projectApi } from '@/api/config';
import { MemberProjects } from '@/features/research/MemberProjects';
import { ApiError, errorMessage } from '@/api/client';
import type { ResearchProject, ResearchProjectCatalog } from '@/api/types';
import { Badge } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import {
  describeResearchProjectError,
  fetchResearchProjectCatalog,
} from '@/features/research/catalog';
import { WorkbenchAuthGate } from '@/features/workbench/AuthGate';
import { isVerifierOnlyRoles } from '@/features/workbench/utils';

function followKey(host: string, memberId: string | null): string {
  const identity = memberId === null ? 'host' : encodeURIComponent(memberId);
  return `proofmesh:research-projects:follow:${host}:${identity}`;
}

function readFollowed(storageKey: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeFollowed(storageKey: string, followed: Set<string>): boolean {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify([...followed]));
    return true;
  } catch {
    return false;
  }
}

function statusLabel(status: ResearchProject['status']): string {
  return status === 'active' ? '进行中' : status === 'paused' ? '已暂停' : '已归档';
}

function ProjectCard({
  project,
  followed,
  followDisabled = false,
  unsaved,
  onToggleFollow,
}: {
  project: ResearchProject;
  followed: boolean;
  followDisabled?: boolean;
  unsaved: boolean;
  onToggleFollow: () => void;
}) {
  const configured = project.binding_status === 'configured';
  return (
    <article className="card project-card" aria-label={project.display_name}>
      <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stack" data-gap="xs">
          <div className="cluster">
            <h2>{project.display_name}</h2>
            <Badge>{project.project_id}</Badge>
            <Badge>{statusLabel(project.status)}</Badge>
            <Badge>v{project.version}</Badge>
          </div>
          <p>{project.summary}</p>
        </div>
        <button
          type="button"
          className={followed ? 'button button-small' : 'button button-small button-quiet'}
          aria-pressed={followed}
          disabled={followDisabled}
          onClick={onToggleFollow}
        >
          {followed ? '取消关注' : '关注'}
        </button>
        {unsaved && <span role="status" className="notice">浏览器未能保存关注设置，更改仅本次访问有效，刷新后会丢失。</span>}
      </div>

      <div className="stack project-section" data-gap="xs">
        <h3>研究方向</h3>
        <ul>
          {project.directions.map((direction) => (
            <li key={direction.id}>
              <strong>{direction.id} · {direction.label}</strong>：{direction.description}
            </li>
          ))}
        </ul>
      </div>

      <div className="cluster project-meta">
        <span><strong>维护者：</strong>{project.maintainers.length ? project.maintainers.join('、') : '待核对'}</span>
        <span><strong>预计开销：</strong>{project.cost_hint || '以任务页和调用方预算为准'}</span>
      </div>

      <div className="stack project-section" data-gap="xs">
        <h3>工作范围</h3>
        <p>
          <Badge>{configured ? '已关联任务' : '待关联'}</Badge>{' '}
          {project.binding_note}
        </p>
        <p className="hint">
          当前接口只展示服务端批准的范围；可领数与资格尚未评估，以任务页和当前身份为准。
          {project.scope_note}
        </p>
        {configured ? (
          <ul>
            {project.task_bindings.map((binding) => (
              <li key={binding.task_id}>
                <Link to={`/workbench/${encodeURIComponent(binding.task_id)}`}>
                  {binding.task_id}
                </Link>
                <span className="hint">
                  {' '}· {binding.allowed_work_types.join(' / ')}
                  {binding.node_scope.length ? ` · 节点范围 ${binding.node_scope.join(', ')}` : ' · 整题范围待核对'}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="stack project-section" data-gap="xs">
        <h3>验收标准</h3>
        <ul>
          {project.acceptance.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </div>

      <div className="stack project-section" data-gap="xs">
        <h3>最近成果</h3>
        {project.recent_results.length ? (
          <ul>
            {project.recent_results.map((item) => <li key={item}>{item}</li>)}
          </ul>
        ) : <p className="hint">暂无可公开的最近成果。</p>}
      </div>

      <div className="cluster project-actions">
        <Link className="button button-small button-primary" to={`/projects/${encodeURIComponent(project.project_id)}`}>
          进入项目工作台
        </Link>
        <Link className="button button-small" to="/workbench">回到工作台</Link>
        {configured && project.task_bindings[0] ? (
          <Link
            className="button button-small button-primary"
            to={`/workbench/${encodeURIComponent(project.task_bindings[0].task_id)}`}
          >
            查看任务
          </Link>
        ) : null}
      </div>
    </article>
  );
}

export function ProjectsPage() {
  const { bootstrap } = useSession();
  return projectApi(bootstrap) === 'legacy'
    ? <LegacyProjectsPage />
    : <MemberProjects />;
}

function LegacyProjectsPage() {
  const session = useSession();
  useEffect(() => {
    document.title = '研究项目 · ProofMesh';
  }, []);

  const verifierOnly = session.connected && isVerifierOnlyRoles(session.roles);
  const identityReady = session.connected && session.health !== null;
  const memberId = identityReady ? session.memberId : null;
  const host = typeof window === 'undefined' ? 'no-window' : window.location.host;
  const followStorageKey = useMemo(
    () => (identityReady ? followKey(host, memberId) : null),
    [identityReady, host, memberId],
  );
  const [followedState, setFollowedState] = useState<{ scopeKey: string; ids: Set<string>; unsaved?: string } | null>(() =>
    followStorageKey ? { scopeKey: followStorageKey, ids: readFollowed(followStorageKey) } : null,
  );
  useEffect(() => {
    setFollowedState(
      followStorageKey ? { scopeKey: followStorageKey, ids: readFollowed(followStorageKey) } : null,
    );
  }, [followStorageKey]);
  const followed = useMemo(() => {
    if (!followStorageKey) return new Set<string>();
    if (followedState?.scopeKey === followStorageKey) return followedState.ids;
    return readFollowed(followStorageKey);
  }, [followStorageKey, followedState]);
  const query = useQuery<ResearchProjectCatalog>({
    key: identityReady && !verifierOnly ? `research-projects:${memberId ?? 'host'}:${session.authEpoch}` : null,
    enabled: identityReady && !verifierOnly,
    fetcher: (signal) => fetchResearchProjectCatalog(session.client, signal),
  });

  if (!session.bootstrapReady) {
    return (
      <div className="section">
        <h1>研究项目 / #725</h1>
        <p>正在读取项目目录…</p>
        <p className="hint">请求超时会自动重试，稍后将给出可重试提示。</p>
      </div>
    );
  }
  if (!session.connected || verifierOnly) {
    return (
      <div className="section">
        <h1>研究项目 / #725</h1>
        <WorkbenchAuthGate verifierOnly={verifierOnly} />
      </div>
    );
  }
  if (!identityReady) {
    if (session.healthError) {
      const status = session.healthError instanceof ApiError ? session.healthError.status : null;
      const isAuthError = status === 401 || status === 403;
      const heading =
        status === 401 ? '身份鉴权失效' : status === 403 ? '当前凭据无权访问' : '项目服务暂不可用';
      const detail =
        status === 401
          ? '当前令牌无效或已过期，请清理令牌后重新登录，或重试校验。'
          : status === 403
            ? '当前凭据缺少访问权限，请确认账号权限或切换令牌后重试。'
            : null;
      return (
        <div className="section">
          <h1>研究项目 / #725</h1>
          <section className="card" role="alert">
            <h2>{heading}</h2>
            {detail ? <p>{detail}</p> : null}
            <p className="hint">{errorMessage(session.healthError)}</p>
            <div className="cluster">
              <button
                type="button"
                className="button button-small"
                disabled={session.healthLoading}
                onClick={() => session.refreshHealth()}
              >
                重新读取
              </button>
              {isAuthError && session.token ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => session.setToken('')}
                >
                  清理令牌
                </button>
              ) : isAuthError && session.bootstrap.github_bound ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => void session.signOutGithub()}
                >
                  退出登录
                </button>
              ) : null}
            </div>
          </section>
        </div>
      );
    }
    return (
      <div className="section">
        <h1>研究项目 / #725</h1>
        <p>正在读取项目目录…</p>
        <p className="hint">请求超时会自动重试，稍后将给出可重试提示。</p>
      </div>
    );
  }
  if ((query.loading && !query.data) || (query.data === null && !query.error)) {
    return (
      <div className="section">
        <h1>研究项目 / #725</h1>
        <p>正在读取项目目录…</p>
        <p className="hint">请求超时会自动重试，稍后将给出可重试提示。</p>
      </div>
    );
  }
  if (query.error) {
    const copy = describeResearchProjectError(query.error);
    return (
      <div className="section">
        <h1>研究项目 / #725</h1>
        <section className="card" role="alert">
          <h2>{copy.heading}</h2>
          <p>{copy.detail}</p>
          <p className="hint">服务返回：{errorMessage(query.error)}</p>
          <button type="button" className="button button-small" onClick={() => query.refresh()}>
            重新读取
          </button>
        </section>
      </div>
    );
  }
  const projects = query.data?.projects ?? [];
  const toggle = (projectId: string) => {
    if (!followStorageKey) return;
    const base =
      followedState?.scopeKey === followStorageKey
        ? followedState.ids
        : readFollowed(followStorageKey);
    const next = new Set(base);
    if (next.has(projectId)) next.delete(projectId);
    else next.add(projectId);
    const saved = writeFollowed(followStorageKey, next);
    setFollowedState({ scopeKey: followStorageKey, ids: next, unsaved: saved ? undefined : projectId });
  };
  return (
    <div className="section">
      <div className="cluster" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1>研究项目 / #725</h1>
          <p className="hint">项目入口只读：展示服务端批准的范围、方向和验收标准；关注只保存在本浏览器，不自动认领或启动模型。</p>
        </div>
        <Link className="button button-small" to="/workbench">工作台</Link>
      </div>
      <section className="card" aria-label="客户端操作指引">
        <h2>从网页到客户端</h2>
        <p className="hint">
          网页只展示经批准的项目范围，不在浏览器保存长期令牌，也不显示未经核实的可领数。
          客户端用既有 <code>proofmesh-client api /api/research/projects --url ... --token-file ...</code>
          读取同一项目标识，再由 <code>mcp</code> 按任务页批准的范围参与；关注不会自动认领或启动模型调用。
          项目接口暂不可用时会保留重试提示，不退回成“可领”状态。
        </p>
      </section>
      {projects.length === 0 ? (
        <section className="card">
          <h2>当前没有可见的研究项目</h2>
          <p className="hint">请联系维护者确认项目配置和当前身份的可见范围。</p>
        </section>
      ) : (
        <div className="stack" data-gap="md">
          {projects.map((project) => (
            <ProjectCard
              key={project.project_id}
              project={project}
              followed={followed.has(project.project_id)}
              followDisabled={!followStorageKey}
              unsaved={followedState?.scopeKey === followStorageKey && followedState.unsaved === project.project_id}
              onToggleFollow={() => toggle(project.project_id)}
            />
          ))}
        </div>
      )}
      <p className="hint" data-follow-scope={followStorageKey ?? undefined}>
        关注偏好按当前 Host 与成员身份保存在浏览器作用域；退出登录、切换身份或版本变化后需重新核对项目。
      </p>
    </div>
  );
}
