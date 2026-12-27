import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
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
});
