import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { paths, type Reader } from '@/api/endpoints';
import { useQuery } from '@/core/hooks';
import { retryTransientRead } from '@/core/retry';
import { useSession } from '@/core/session';
import { WorkbenchAuthGate } from '@/features/workbench/AuthGate';
import { isVerifierOnlyRoles } from '@/features/workbench/utils';
import {
  describeResearchProjectError,
  RESEARCH_PROJECTS_MAX_ATTEMPTS,
  RESEARCH_PROJECTS_RETRY_DELAYS_MS,
  RESEARCH_PROJECTS_TIMEOUT_MS,
} from './catalog';

type Project = { project_id: string; title: string; owner_id: string };
type Bench = { bench_id: string; enabled: boolean; manifest_version: string };
type ProjectPage = { items: Project[]; next_after: string | null };
type ProjectDetail = Project & { benches: Bench[] };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isProject(value: unknown): value is Project {
  return (
    record(value) &&
    typeof value.project_id === 'string' &&
    !!value.project_id &&
    typeof value.title === 'string' &&
    typeof value.owner_id === 'string'
  );
}

function isBench(value: unknown): value is Bench {
  return (
    record(value) &&
    typeof value.bench_id === 'string' &&
    typeof value.enabled === 'boolean' &&
    typeof value.manifest_version === 'string'
  );
}

async function readProject(
  client: Reader,
  signal: AbortSignal,
  projectId?: string,
  after?: string,
): Promise<ProjectPage | ProjectDetail> {
  const path = projectId ? paths.memberProject(projectId) : paths.memberProjects(after);
  const data = await retryTransientRead(
    (request) =>
      client.get<unknown>(path, {
        signal: request,
        timeoutMs: RESEARCH_PROJECTS_TIMEOUT_MS,
        noCache: true,
      }),
    signal,
    { attempts: RESEARCH_PROJECTS_MAX_ATTEMPTS, delaysMs: RESEARCH_PROJECTS_RETRY_DELAYS_MS },
  );
  if (projectId) {
    if (
      isProject(data) &&
      data.project_id === projectId &&
      'benches' in data &&
      Array.isArray(data.benches) &&
      data.benches.every(isBench)
    ) {
      return { ...data, benches: data.benches };
    }
  } else if (record(data) && Array.isArray(data.items) && data.items.every(isProject)) {
    const next = data.next_after;
    if (
      next === null ||
      (typeof next === 'string' &&
        next.length > 0 &&
        next !== after &&
        next === data.items.at(-1)?.project_id)
    ) {
      return { items: data.items, next_after: next };
    }
  }
  throw new Error('项目响应格式不符合 v4 契约，请确认 Host 版本。');
}

function Failure({ error, retry, busy }: { error: Error; retry: () => void; busy: boolean }) {
  const session = useSession();
  const status = error instanceof ApiError ? error.status : null;
  const copy = describeResearchProjectError(error);
  return (
    <section className="card" role="alert">
      <h2>{status === 401 ? '身份鉴权失效' : status === 403 ? '当前凭据无权访问' : copy.heading}</h2>
      <p>{errorMessage(error)}</p>
      <div className="cluster">
        <button type="button" className="button button-small" disabled={busy} onClick={retry}>
          重新读取
        </button>
        {busy && <span role="status">正在重试…</span>}
        {(status === 401 || status === 403) &&
          (session.token ? (
            <button type="button" onClick={() => session.setToken('')}>
              清理令牌
            </button>
          ) : (
            <Link to="/account">前往个人中心</Link>
          ))}
      </div>
    </section>
  );
}

function Directory({ projectId }: { projectId?: string }) {
  const session = useSession();
  const [history, setHistory] = useState<string[]>([]);
  const after = history.at(-1);
  const query = useQuery({
    key: JSON.stringify([projectId, after]),
    fetcher: (signal) => readProject(session.client, signal, projectId, after),
  });
  const data = query.data;
  const title = data && 'benches' in data ? data.title : '研究项目';
  useEffect(() => {
    document.title = title + ' · ProofMesh';
  }, [title]);

  if (query.error) {
    return <Failure error={query.error} retry={query.refresh} busy={query.loading} />;
  }
  if (!data || query.loading) return <p role="status">正在读取项目目录…</p>;
  if ('benches' in data) {
    return (
      <article className="card">
        <h2>{data.title}</h2>
        <p>
          项目 ID <code>{data.project_id}</code> · 所有者 {data.owner_id}
        </p>
        <h3>已绑定研究台</h3>
        {data.benches.length === 0 ? (
          <p>尚未绑定研究台。</p>
        ) : (
          <ul>
            {data.benches.map((bench) => (
              <li key={bench.bench_id}>
                {bench.bench_id} · {bench.manifest_version} · {bench.enabled ? '已启用' : '已停用'}
              </li>
            ))}
          </ul>
        )}
      </article>
    );
  }
  const next = data.next_after;
  return (
    <div className="stack">
      {data.items.length === 0 && <h2>{after ? '本页无项目' : '当前没有可见的研究项目'}</h2>}
      {data.items.map((project) => (
        <article className="card" key={project.project_id}>
          <h2>
            <Link to={'/projects/' + encodeURIComponent(project.project_id)}>{project.title}</Link>
          </h2>
          <p>
            项目 ID <code>{project.project_id}</code> · 所有者 {project.owner_id}
          </p>
        </article>
      ))}
      <div className="cluster">
        {after && (
          <button className="button button-small" onClick={() => setHistory(history.slice(0, -1))}>
            上一页
          </button>
        )}
        {next && (
          <button className="button button-small" onClick={() => setHistory([...history, next])}>
            下一页
          </button>
        )}
      </div>
    </div>
  );
}

/** v4 is member-scoped. Never infer approval, claims or legacy closeout actions from a summary. */
export function MemberProjects() {
  const session = useSession();
  const { projectId } = useParams();
  const verifierOnly = isVerifierOnlyRoles(session.roles);
  useEffect(() => {
    document.title = '研究项目 · ProofMesh';
  }, [projectId]);
  let content;
  if (!session.bootstrapReady) {
    content = <p role="status">正在读取项目目录…</p>;
  } else if (!session.connected || verifierOnly) {
    content = <WorkbenchAuthGate verifierOnly={verifierOnly} />;
  } else if (!session.health) {
    content = session.healthError ? (
      <Failure error={session.healthError} busy={session.healthLoading} retry={session.refreshHealth} />
    ) : (
      <p role="status">正在读取项目目录…</p>
    );
  } else {
    content = (
      <Directory
        key={JSON.stringify([session.authEpoch, session.memberId, projectId])}
        projectId={projectId}
      />
    );
  }
  return (
    <div className="section">
      <h1>研究项目</h1>
      {projectId && <Link to="/projects">返回研究项目</Link>}
      {content}
    </div>
  );
}
