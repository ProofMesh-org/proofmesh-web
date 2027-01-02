import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { reads } from '../src/api/endpoints';
import { writeStoredToken } from '../src/core/session';
import { verificationLabel } from '../src/features/research/verification';
import { mockHost, type Route } from './helpers';

function authRoutes(extra: Record<string, Route> = {}): Record<string, Route> {
  return {
    'GET /api/web/bootstrap': {
      body: { github_enabled: false, tokenless_workbench: false, project_api: 'v4', capabilities: ['projects', 'tasks'] },
    },
    'GET /api/health': {
      body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '4.2.1' },
    },
    'GET /api/v4/projects': {
      body: {
        items: [{ project_id: 'sample', title: 'Synthetic Project', owner_id: 'ada', visibility: 'public' }],
        next_after: null,
      },
    },
    'GET /api/site-notices': { body: { notices: [] } },
    ...extra,
  };
}

function renderProjects(path = '/projects') {
  window.history.pushState({}, '', path);
  return render(<App />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  delete window.__PROOFMESH_CONFIG__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProjectsPage v4 entry', () => {
  it('separates known Lean mirrors from experiment projects on old Hosts', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes({
      'GET /api/v4/projects': {
        body: {
          items: ['goldbach', 'erdos', 'ben-green', 'triangle-log-saving', 'twin-primes', 'collatz', 'goldbach-lab'].sort()
            .map((project_id) => ({ project_id, title: 'Project ' + project_id, owner_id: 'ada', visibility: 'public' })),
          next_after: 'twin-primes',
        },
      },
    }));
    renderProjects();
    expect(await screen.findByText('Project goldbach-lab')).toBeVisible();
    expect(screen.getAllByText(/^Project /)).toHaveLength(1);
    expect(screen.getByRole('link', { name: '证明工作台按专题选题' })).toHaveAttribute('href', '/workbench');
    expect(screen.getByRole('button', { name: '下一页' })).toBeEnabled();
    fireEvent.click(screen.getByLabelText(/显示旧专题项目/));
    expect(screen.getByRole('link', { name: 'Project goldbach' })).toHaveAttribute('href', '/projects/goldbach');
    expect(screen.getAllByText(/^Project /)).toHaveLength(7);
  });

  it('always routes through v4 /api/v4/projects and never calls retired /api/research/projects', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes());
    renderProjects();
    expect(await screen.findByText('Synthetic Project')).toBeVisible();
    expect(calls.some(({ path }) => path.startsWith('/api/v4/projects'))).toBe(true);
    expect(calls.some(({ path }) => path.includes('/api/research/projects'))).toBe(false);
  });

  it.each(['/projects', '/projects/sample', '/projects/sample/work/example'])(
    'does not request project routes when projects capability is disabled at %s',
    async (path) => {
      writeStoredToken('tok-prover');
      const { calls } = mockHost(
        authRoutes({
          'GET /api/web/bootstrap': { body: { github_enabled: false, capabilities: ['tasks'] } },
        }),
      );
      renderProjects(path);
      expect(await screen.findByText('当前站点未启用研究项目。')).toBeVisible();
      expect(screen.queryByRole('link', { name: '研究项目' })).toBeNull();
      expect(calls.some(({ path: reqPath }) => reqPath.includes('/projects'))).toBe(false);
    },
  );

  it('gates verifier-only tokens without requesting /api/v4/projects', async () => {
    writeStoredToken('tok-verifier');
    const { calls } = mockHost(
      authRoutes({
        'GET /api/health': {
          status: 200,
          body: { ok: true, role: 'verifier', roles: ['draft_verifier'], member_id: 'v-1', version: '4.2.1' },
        },
      }),
    );
    renderProjects();
    expect(await screen.findByText(/验证节点|verifier/i)).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/v4/projects'))).toBe(false);
  });

  it('maps v4 verification statuses narrowly (T08 C-008)', () => {
    expect(verificationLabel('unverified')).toBe('未获可信确认');
    expect(verificationLabel('verified')).toBe('可信验证通过');
    expect(verificationLabel('')).toBe('验证状态未知');
    expect(verificationLabel('custom_status')).toBe('custom_status');
  });

  it('starts work detail and project summary fetches in parallel without waiting on project metadata', async () => {
    let releaseProject!: (value: unknown) => void;
    const projectGate = new Promise<unknown>((resolve) => {
      releaseProject = resolve;
    });
    const spy = vi.spyOn(reads, 'memberProject').mockImplementation(() => projectGate);
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, project_api: 'v4', capabilities: ['projects'] },
      },
      'GET /api/site-notices': { body: { notices: [] } },
      'GET /api/v4/projects/sample/work/w1': {
        body: {
          project_id: 'sample',
          work_id: 'w1',
          bench_id: 'b1',
          manifest_version: 'v1',
          kind: 'analysis',
          title: 'Parallel Work Item',
          status: 'OPEN',
          enabled: true,
          work_version: 1,
          lease_epoch: 0,
          verification_status: 'verified',
          holder_id: null,
          expires_at: null,
          delivery_id: null,
          spec: {},
          sources: [],
          events: [],
        },
      },
    });
    renderProjects('/projects/sample/work/w1');
    expect(await screen.findByText('Parallel Work Item')).toBeVisible();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.path === '/api/v4/projects/sample/work/w1')).toBe(true);
    await act(async () => {
      releaseProject({
        project_id: 'sample',
        title: 'Synthetic Project',
        owner_id: 'ada',
        visibility: 'public',
        benches: [],
      });
    });
    expect(await screen.findByText('Synthetic Project')).toBeVisible();
  });
});
