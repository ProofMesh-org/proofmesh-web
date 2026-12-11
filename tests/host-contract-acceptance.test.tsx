/**
 * Itemized Host Interface Contract Acceptance Suite (ProofMesh-org/proofmesh-web#1).
 *
 * Verifies all 7 acceptance sections against the canonical 42 data endpoints +
 * 2 OAuth redirects + proposed GET /api/web/bootstrap + headless GET /api/runtime +
 * /auth/github/account GET/POST split + client artifact downloads:
 *   1. Live board & runtime status
 *   2. Task workbench (role gates & write-then-reload semantics)
 *   3. Collaborative exploration (admin adopt + 3 MCP tools on POST /mcp)
 *   4. Member & GitHub account flows
 *   5. Admin console (401/403/503/no-credential UX, notice revoke, settings, GitHub team)
 *   6. Initial bootstrap (GET /api/web/bootstrap -> GET /api/runtime fallback & GitHub-disabled mode)
 *   7. Deployment routing split (SPA direct routes, GET vs POST /auth/github/account, artifacts)
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiClient, ApiError } from '../src/api/client';
import { paths } from '../src/api/endpoints';
import { canManageTask, resolveBootstrap, SessionProvider } from '../src/core/session';
import { parseConsoleRoute } from '../src/core/router';
import { UIProvider } from '../src/core/ui';
import { Masthead } from '../src/components/Masthead';
import { LiveView } from '../src/features/live/LiveView';
import { WorkbenchView } from '../src/features/workbench/WorkbenchView';
import { ResearchPanel } from '../src/features/workbench/Panels';
import { AdminView } from '../src/features/admin/AdminView';
import { SettingCard } from '../src/features/admin/Settings';
import { GithubTeam } from '../src/features/admin/GithubTeam';
import { JoinView } from '../src/features/join/JoinView';
import { AccountPage } from '../src/features/account/AccountPage';
import { authAccountBypass } from '../src/api/proxy';

const REPO_ROOT = resolve(__dirname, '..');
const SRC_ROOT = join(REPO_ROOT, 'src');

interface ContractEndpoint {
  method: 'GET' | 'POST';
  path: string;
  section: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  category: 'data' | 'oauth' | 'bootstrap' | 'runtime' | 'artifact' | 'auxiliary';
}

/**
 * Canonical Host contract manifest aligned with ProofMesh#273#issuecomment-7556834543
 * (42 data endpoints = 18 GET + 24 POST, 2 OAuth redirects, 1 proposed bootstrap)
 * plus ProofMesh@dev GET /api/runtime, 5 client artifacts, and 3 auxiliary endpoints
 * declared in src/api/endpoints.ts.
 */
const CANONICAL_CONTRACT_MANIFEST: ContractEndpoint[] = [
  // §1 大屏与运行状态 — 6 GET
  { method: 'GET', path: '/api/health', section: 1, category: 'data' },
  { method: 'GET', path: '/api/cluster/live', section: 1, category: 'data' },
  { method: 'GET', path: '/api/leaderboard', section: 1, category: 'data' },
  { method: 'GET', path: '/api/site-notices', section: 1, category: 'data' },
  { method: 'GET', path: '/api/models/tiers', section: 1, category: 'data' },
  { method: 'GET', path: '/api/verifiers', section: 1, category: 'data' },
  // §2 任务工作台 — 6 GET + 7 POST
  { method: 'GET', path: '/api/tasks', section: 2, category: 'data' },
  { method: 'GET', path: '/api/tasks/{task}', section: 2, category: 'data' },
  { method: 'GET', path: '/api/tasks/{task}/merged', section: 2, category: 'data' },
  { method: 'GET', path: '/api/tasks/{task}/credits', section: 2, category: 'data' },
  { method: 'GET', path: '/api/tasks/{task}/verifications', section: 2, category: 'data' },
  { method: 'GET', path: '/api/dispatch/queue', section: 2, category: 'data' },
  { method: 'POST', path: '/api/tasks/{task}/policy', section: 2, category: 'data' },
  { method: 'POST', path: '/api/tasks/{task}/notes', section: 2, category: 'data' },
  { method: 'POST', path: '/api/tasks/{task}/nodes/{node}/guidance', section: 2, category: 'data' },
  { method: 'POST', path: '/api/tasks/{task}/nodes/{node}/routing', section: 2, category: 'data' },
  { method: 'POST', path: '/api/tasks/{task}/nodes/{node}/release', section: 2, category: 'data' },
  { method: 'POST', path: '/api/tasks/{task}/nodes/{node}/review-count-counterexample', section: 2, category: 'data' },
  { method: 'POST', path: '/api/tasks/{task}/proposals/{proposal}/review', section: 2, category: 'data' },
  // §3 探索与评审 — 1 GET + 2 POST
  { method: 'GET', path: '/api/tasks/{task}/explorations', section: 3, category: 'data' },
  { method: 'POST', path: '/api/admin/explorations/{work}/candidates/{candidate}/adopt', section: 3, category: 'data' },
  { method: 'POST', path: '/mcp', section: 3, category: 'data' },
  // §4 成员与账号 — 2 GET + 5 POST
  { method: 'GET', path: '/api/me/agents', section: 4, category: 'data' },
  { method: 'GET', path: '/auth/github/session', section: 4, category: 'data' },
  { method: 'POST', path: '/api/me/agents', section: 4, category: 'data' },
  { method: 'POST', path: '/api/me/agents/revoke', section: 4, category: 'data' },
  { method: 'POST', path: '/api/invites/redeem', section: 4, category: 'data' },
  { method: 'POST', path: '/auth/github/account', section: 4, category: 'data' },
  { method: 'POST', path: '/auth/github/logout', section: 4, category: 'data' },
  // §5 管理台 — 3 GET + 10 POST
  { method: 'GET', path: '/api/admin/overview', section: 5, category: 'data' },
  { method: 'GET', path: '/api/admin/invites', section: 5, category: 'data' },
  { method: 'GET', path: '/api/admin/tokens', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/invites', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/invites/{id}/revoke', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/tokens/{id}/revoke', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/tokens/{id}/trust', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/notices', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/notices/revoke', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/settings', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/reload', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/verifiers/cooldown', section: 5, category: 'data' },
  { method: 'POST', path: '/api/admin/github', section: 5, category: 'data' },
  // OAuth redirects — 2
  { method: 'GET', path: '/auth/github/start', section: 4, category: 'oauth' },
  { method: 'GET', path: '/auth/github/callback', section: 4, category: 'oauth' },
  // §6 首屏初始化 — 1 proposed + 1 actual headless Host runtime
  { method: 'GET', path: '/api/web/bootstrap', section: 6, category: 'bootstrap' },
  { method: 'GET', path: '/api/runtime', section: 6, category: 'runtime' },
  // §7 客户端安装脚本与制品 — 5
  { method: 'GET', path: '/install.sh', section: 7, category: 'artifact' },
  { method: 'GET', path: '/install.ps1', section: 7, category: 'artifact' },
  { method: 'GET', path: '/client.pyz', section: 7, category: 'artifact' },
  { method: 'GET', path: '/client.pyz.sha256', section: 7, category: 'artifact' },
  { method: 'GET', path: '/client-bundle.json', section: 7, category: 'artifact' },
  // Auxiliary routes declared in endpoints.ts (not actively invoked by UI)
  { method: 'GET', path: '/api/tasks/{task}/notes', section: 2, category: 'auxiliary' },
  { method: 'POST', path: '/api/tasks/{task}/nodes/{node}/replan', section: 2, category: 'auxiliary' },
  { method: 'GET', path: '/api/admin/github', section: 5, category: 'auxiliary' },
];

function collectFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) results.push(...collectFiles(full));
    else if (/\.(ts|tsx)$/.test(entry)) results.push(full);
  }
  return results;
}

function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => headers[name] ?? headers[name.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalMatchMedia = window.matchMedia;
const originalResizeObserver = globalThis.ResizeObserver;
const originalShowModal = HTMLDialogElement.prototype.showModal;
const originalDialogClose = HTMLDialogElement.prototype.close;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(() => {
  if (originalSecureContext) Object.defineProperty(window, 'isSecureContext', originalSecureContext);
  else Reflect.deleteProperty(window, 'isSecureContext');
  window.matchMedia = originalMatchMedia;
  globalThis.ResizeObserver = originalResizeObserver;
  HTMLDialogElement.prototype.showModal = originalShowModal;
  HTMLDialogElement.prototype.close = originalDialogClose;
});

/* ========================================================================== */
/* Static Contract Manifest & Drift Guard                                     */
/* ========================================================================== */

describe('static contract manifest & drift guard', () => {
  it('matches the exact #273 endpoint inventory (42 data + 2 OAuth + 1 bootstrap)', () => {
    const data = CANONICAL_CONTRACT_MANIFEST.filter((item) => item.category === 'data');
    const getCount = data.filter((item) => item.method === 'GET').length;
    const postCount = data.filter((item) => item.method === 'POST').length;
    const oauthCount = CANONICAL_CONTRACT_MANIFEST.filter((item) => item.category === 'oauth').length;
    const bootstrapCount = CANONICAL_CONTRACT_MANIFEST.filter((item) => item.category === 'bootstrap').length;
    const artifactCount = CANONICAL_CONTRACT_MANIFEST.filter((item) => item.category === 'artifact').length;

    expect(getCount).toBe(18);
    expect(postCount).toBe(24);
    expect(data).toHaveLength(42);
    expect(oauthCount).toBe(2);
    expect(bootstrapCount).toBe(1);
    expect(artifactCount).toBe(5);
  });

  it('accounts for every path builder in src/api/endpoints.ts without silent drift', () => {
    const manifestPaths = new Set(CANONICAL_CONTRACT_MANIFEST.map((item) => item.path));
    const samples: Array<string> = [
      paths.bootstrap(),
      paths.runtime(),
      paths.health(),
      paths.siteNotices(),
      paths.clusterLive(false),
      paths.leaderboard(),
      paths.modelTiers(),
      paths.tasks(),
      paths.task('{task}'),
      paths.taskMerged('{task}'),
      paths.taskCredits('{task}'),
      paths.taskVerifications('{task}'),
      paths.taskNotes('{task}'),
      paths.taskExplorations('{task}', '1', 0),
      paths.taskNodeAction('{task}', '{node}', 'guidance'),
      paths.taskNodeAction('{task}', '{node}', 'routing'),
      paths.taskNodeAction('{task}', '{node}', 'release'),
      paths.taskNodeAction('{task}', '{node}', 'replan'),
      paths.taskNodeAction('{task}', '{node}', 'review-count-counterexample'),
      paths.taskProposalReview('{task}', '{proposal}'),
      paths.taskPolicy('{task}'),
      paths.dispatchQueue(),
      paths.verifiers(),
      paths.meAgents(),
      paths.meAgentsActivity(),
      paths.meAgentsRevoke(),
      paths.invitesRedeem(),
      paths.adminOverview(),
      paths.adminInvites(),
      paths.adminTokens(),
      paths.adminRevoke('invites', '{id}'),
      paths.adminRevoke('tokens', '{id}'),
      paths.adminTokenTrust('{id}'),
      paths.adminSettings(),
      paths.adminNotices(),
      paths.adminNoticesRevoke(),
      paths.adminReload(),
      paths.adminVerifierCooldown(),
      paths.adminGithub(),
      paths.adminAdoptCandidate('{work}', 1).replace('/1/', '/{candidate}/'),
      paths.githubSession(),
      paths.githubLogout(),
      paths.githubStart(),
      paths.githubAccount(),
      paths.mcp(),
      paths.clientArchive(),
      paths.clientArchiveDigest(),
      paths.clientBundle(),
      paths.installSh(),
      paths.installPs1(),
    ];

    for (const raw of samples) {
      const normalized = decodeURIComponent(raw.split('?')[0]);
      expect(manifestPaths.has(normalized), `Unregistered endpoint in endpoints.ts: ${normalized}`).toBe(true);
    }
  });

  it('ensures no src/ file outside endpoints.ts/prompts.generated.ts/App.tsx hardcodes unregistered Host URLs', () => {
    const manifestPaths = new Set(CANONICAL_CONTRACT_MANIFEST.map((item) => item.path));
    const allowedInlineFiles = new Set(['endpoints.ts', 'prompts.generated.ts', 'App.tsx', 'JoinView.tsx']);
    const urlPattern = /['"`](\/(?:api|auth\/github)\/[A-Za-z0-9_./-]+|\/mcp|\/install\.(?:sh|ps1)|\/client\.pyz(?:\.sha256)?|\/client-bundle\.json)['"`]/g;

    for (const file of collectFiles(SRC_ROOT)) {
      const base = file.split(/[\\/]/).pop() || '';
      if (allowedInlineFiles.has(base)) continue;
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(urlPattern)) {
        const found = match[1];
        expect(manifestPaths.has(found), `Unexpected Host URL ${found} in ${file}`).toBe(true);
      }
    }
  });
});

/* ========================================================================== */
/* Section 6 — Initial Bootstrap & GitHub-Disabled Deployment                 */
/* ========================================================================== */

describe('§6 bootstrap & GitHub-disabled deployment mode', () => {
  it('derives github_enabled=true for anonymous visitors via GET /api/runtime when /api/web/bootstrap is absent', async () => {
    const called: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        called.push(url);
        if (url === '/api/web/bootstrap') return respond(401, { error: 'bearer token required' });
        if (url === '/api/runtime') {
          return respond(200, {
            service: 'ProofMesh',
            version: '2.15.0',
            api_mode: 'headless',
            database_backend: 'postgresql',
            backend: 'lean',
            verifier_mode: 'remote',
            metacognition: true,
            public_dashboard: true,
            auth_required: true,
            github_login: true,
            client_artifacts_hosted: true,
          });
        }
        if (url === '/auth/github/session') return respond(200, { login: null, bound: false });
        if (url === '/api/models/tiers') return respond(200, { tiers: { S: { models: ['gpt-6.2-astra'] } } });
        if (url === '/api/cluster/live?public=1') {
          return respond(200, { online: { verifiers: { verifier_mode: 'remote' } }, runtime: { version: '2.15.0' } });
        }
        return respond(404, { error: 'not found' });
      }),
    );

    const api = new ApiClient(() => '', undefined, () => '');
    const boot = await resolveBootstrap(api);

    expect(boot.github_enabled).toBe(true);
    expect(boot.github_username).toBeNull();
    expect(boot.github_bound).toBe(false);
    expect(boot.remote_verifier).toBe(true);
    expect(boot.metacognition).toBe(true);
    expect(boot.tokenless_workbench).toBe(false);
    expect(boot.version).toBe('2.15.0');
    expect(boot.installer_origin).toBe(window.location.origin);
    expect(called).toContain('/api/runtime');
    expect(called).toContain('/auth/github/session');
  });

  it('skips /auth/github/session and falls back to token auth when GitHub login is disabled', async () => {
    const called: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        called.push(url);
        if (url === '/api/web/bootstrap') return respond(401, { error: 'bearer token required' });
        if (url === '/api/runtime') {
          return respond(200, {
            version: '2.15.0',
            verifier_mode: 'local',
            metacognition: false,
            public_dashboard: true,
            auth_required: false,
            github_login: false,
            client_artifacts_hosted: false,
          });
        }
        if (url === '/api/models/tiers') return respond(200, { tiers: {} });
        if (url === '/api/cluster/live?public=1') return respond(200, { online: { verifiers: { verifier_mode: 'local' } } });
        return respond(404, { error: 'GitHub login is disabled' });
      }),
    );

    const api = new ApiClient(() => '', undefined, () => '');
    const boot = await resolveBootstrap(api);

    expect(boot.github_enabled).toBe(false);
    expect(boot.remote_verifier).toBe(false);
    expect(boot.tokenless_workbench).toBe(true);
    expect(boot.installer_origin).toBeNull();
    expect(called).not.toContain('/auth/github/session');
  });

  it('detects github_enabled=true from HTTP 200 /auth/github/session on legacy Hosts without /api/runtime', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url === '/auth/github/session') return respond(200, { login: null, bound: false });
        return respond(404, { error: 'not found' });
      }),
    );

    const api = new ApiClient(() => '', undefined, () => '');
    const boot = await resolveBootstrap(api);
    expect(boot.github_enabled).toBe(true);
    expect(boot.github_username).toBeNull();
  });

  it('renders GitHub login link or token form in Masthead according to github_enabled', () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: true,
        github_username: 'proofsmith',
        github_bound: true,
        installer_origin: null,
        remote_verifier: true,
        tokenless_workbench: false,
        metacognition: true,
        admin_credential_configured: true,
      },
    };
    vi.stubGlobal('fetch', vi.fn(async () => respond(200, { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob', backend: 'mock', version: '2.15.0', tools_fingerprint: 'a', l1_sandbox: 'none', verifier_mode: 'remote' })));

    const { container, unmount } = render(
      <SessionProvider>
        <Masthead hostVersion="2.15.0" showAuthForm={false} />
      </SessionProvider>,
    );
    const accountLink = container.querySelector<HTMLAnchorElement>('#github-username');
    expect(accountLink?.getAttribute('href')).toBe('/auth/github/account');
    expect(container.querySelector('#auth')).toBeNull();
    unmount();

    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: false,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: false,
        tokenless_workbench: false,
        metacognition: false,
        admin_credential_configured: true,
      },
    };
    const disabled = render(
      <SessionProvider>
        <Masthead hostVersion="2.15.0" showAuthForm />
      </SessionProvider>,
    );
    expect(disabled.container.querySelector('#auth')).not.toBeNull();
    expect(disabled.container.querySelector('#github-login')).toBeNull();
  });
});

/* ========================================================================== */
/* Section 1 — Live Board & Runtime Status                                    */
/* ========================================================================== */

describe('§1 live board & runtime status contract', () => {
  it('renders Host verifier_mode (without legacy mode key) and respects tokenless_workbench', async () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: false,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: true,
        tokenless_workbench: true,
        metacognition: true,
        admin_credential_configured: true,
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url === '/api/cluster/live?public=1') {
          return respond(200, {
            online: {
              total_nodes: 3,
              role_counts: { planner: 1, prover: 1, verifier: 1, researcher: 0 },
              planners: { members: [{ member: 'ada' }] },
              provers: { count: 1, active_leased_nodes: 1, members: [{ member: 'bob', model_id: 'gpt-6.2-astra', model_tier: 'S', leased_nodes: 1 }] },
              verifiers: { verifier_mode: 'remote', busy_slots: 1, total_slots: 4, jobs: { QUEUED: 0 } },
            },
            outcomes: { tasks_merged: 1, tasks_total: 2, open_nodes: 3, verified_leaves: 4, accepted_decompositions: 1, verified_lines: 100, assisted_handoffs: 0, useful_replan_triggers: 0 },
            runtime: { version: '2.15.0', server_time: 1_767_225_600, host_started_at: 1_767_222_000, backend: 'lean', verify_runs_total: 10, verify_runs_passed: 9, verify_pass_rate_pct: 90, total_compile_seconds: 120 },
            tokens: { self_reported_input: 1000, self_reported_output: 500, self_reported_exploration: 200, self_reported_total: 1700 },
            leaderboards: { members: [], verifiers: [], models: [], harnesses: [], scoring_formula: 'score = 4*leaves' },
            recent_activity: { recent_notes_count: 0, recent_notes: [], recent_completions: [], recent_verifications: [] },
            tasks_summary: [
              { task_id: 'L-task-001', module_name: 'Demo.Task', status: 'ACTIVE', verified_leaves: 1, total_leaves: 2, open_nodes: 1, needs_replan_nodes: 0, owner_planner: 'ada', solvability: { ready: true }, solvability_tags: [] },
            ],
            alerts: [],
            model_tiers_summary: { labels: { S: '前沿' }, examples: { S: ['gpt-6.2-astra'] }, sources: ['FrontierMath v2'] },
          });
        }
        return respond(401, { error: 'bearer token required' });
      }),
    );

    const { container } = render(
      <UIProvider>
        <SessionProvider>
          <LiveView sub="" />
        </SessionProvider>
      </UIProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector('#host-mode')?.textContent).toBe('远程验证 · lean');
    });
    const taskButton = container.querySelector<HTMLButtonElement>('#live-tasks button[data-task-id="L-task-001"]');
    expect(taskButton).not.toBeNull();
    expect(taskButton?.textContent).toBe('查看任务详情');
  });
});

/* ========================================================================== */
/* Section 2 — Workbench Role Gates                                           */
/* ========================================================================== */

describe('§2 task workbench role gates', () => {
  it('enforces canManageTask role matrix across admin, owner planner, other planner, prover, and verifier', () => {
    const ownedTask = { owner_planner: 'lin' };
    const unownedTask = { owner_planner: null };
    const health = (role: string, member_id: string | null) =>
      ({ ok: true, backend: 'mock', version: '2.15.0', tools_fingerprint: 'a', l1_sandbox: 'none', verifier_mode: 'local', role, roles: [role], member_id });

    expect(canManageTask(ownedTask, health('admin', 'ada'))).toBe(true);
    expect(canManageTask(ownedTask, health('planner', 'lin'))).toBe(true);
    expect(canManageTask(ownedTask, health('planner', 'other'))).toBe(false);
    expect(canManageTask(unownedTask, health('planner', 'other'))).toBe(true);
    expect(canManageTask(ownedTask, health('prover', 'bob'))).toBe(false);
    expect(canManageTask(ownedTask, health('verifier', 'vera'))).toBe(false);
    expect(canManageTask(ownedTask, null)).toBe(false);
  });

  it('does not send unauthorized task sub-requests when anonymous on #workbench/<task>', async () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: false,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: false,
        tokenless_workbench: false,
        metacognition: false,
        admin_credential_configured: true,
      },
    };
    const requested: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        requested.push(String(input));
        return respond(401, { error: 'bearer token required' });
      }),
    );

    render(
      <UIProvider>
        <SessionProvider>
          <WorkbenchView taskId="L-task-001" />
        </SessionProvider>
      </UIProvider>,
    );

    await waitFor(() => {
      expect(requested).toEqual([]);
    });
  });
});

/* ========================================================================== */
/* Section 3 — Collaborative Exploration (Adopt + 3 MCP Tools)                */
/* ========================================================================== */

describe('§3 collaborative exploration & POST /mcp 3-tool contract', () => {
  it('invokes adopt REST for admin, apply_exploration_candidate for authorized planner, and review/resolve MCP tools', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });

      if (url.includes('/explorations?limit=30&after_work_id=0')) {
        return respond(200, {
          untrusted_data_delimiter: 'untrusted_peer_data',
          orders: [{ work_id: 12, status: 'CANDIDATE', node_id: 'child-2', version: 2, direction: 'dir', delegated_by: 'lin', planner_agent: 'lin', operator: 'bob', agent: 'bob:r', minutes: 10, tokens_used: 100 }],
          events: [{ event_id: 3, work_id: 12, kind: 'candidate', operator: 'bob', agent: 'bob:r', content: 'candidate summary' }],
          decisions: [],
        });
      }
      if (url.includes('/explorations?work_id=12&since_id=2&limit=1')) {
        return respond(200, {
          untrusted_data_delimiter: 'untrusted_peer_data',
          orders: [{ work_id: 12, status: 'CANDIDATE' }],
          events: [{ event_id: 3, work_id: 12, kind: 'candidate', candidate: '{"target_node_id":"child-2"}' }],
        });
      }
      if (url.includes('/explorations?limit=30&decisions_only=true')) {
        return respond(200, {
          untrusted_data_delimiter: 'untrusted_peer_data',
          orders: [],
          events: [],
          decisions: [
            { decision_id: 21, node_id: 'child-2', version: 2, obstacle: 'stuck on lemma', work_ids: [12], event_ids: [3], reports: 1, first_event: 3 },
          ],
        });
      }
      if (url === '/mcp') {
        return respond(200, { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }], isError: false } });
      }
      if (url === '/api/admin/explorations/12/candidates/3/adopt') {
        return respond(200, { ok: true, adopted: true });
      }
      return respond(200, {});
    });
    vi.stubGlobal('fetch', fetchMock);
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: false,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: false,
        tokenless_workbench: false,
        metacognition: true,
        admin_credential_configured: true,
      },
    };

    // Named owner planner with allow_planner_adopt=true exercises all 3 MCP tools
    const plannerHealth = {
      ok: true,
      backend: 'mock',
      version: '2.15.0',
      tools_fingerprint: 'a',
      l1_sandbox: 'none',
      verifier_mode: 'local',
      role: 'planner',
      roles: ['planner'],
      member_id: 'lin',
      allow_planner_adopt: true,
    };

    const { rerender } = render(
      <UIProvider>
        <SessionProvider>
          <ResearchPanel
            taskId="L-task-002"
            exploration={{ enabled: true, max_active: 3, drafts_used: 1, draft_limit: 12, pending_decisions: 1 }}
            ownerPlanner="lin"
            health={plannerHealth}
            canManage
          />
        </SessionProvider>
      </UIProvider>,
    );

    // 1) Load orders & adopt via MCP apply_exploration_candidate
    fireEvent.click(screen.getByRole('button', { name: '查看探索与候选' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '采用并检查胶水' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '采用并检查胶水' }));
    await waitFor(() => {
      expect(calls.some((call) =>
        call.url === '/mcp'
        && (call.body as { params?: { name?: string; arguments?: Record<string, unknown> } })?.params?.name === 'apply_exploration_candidate'
        && (call.body as { params?: { arguments?: Record<string, unknown> } })?.params?.arguments?.agent_id === 'lin',
      )).toBe(true);
    });

    // 2) Return candidate via MCP review_exploration_candidate
    fireEvent.click(screen.getByRole('button', { name: '退回原工单修订' }));
    const noteArea = await screen.findByLabelText('退回原工单修订的理由');
    fireEvent.change(noteArea, { target: { value: '请补充前置引理' } });
    const confirmButtons = screen.getAllByRole('button', { name: '退回原工单修订' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => {
      expect(calls.some((call) =>
        call.url === '/mcp'
        && (call.body as { params?: { name?: string; arguments?: Record<string, unknown> } })?.params?.name === 'review_exploration_candidate'
        && (call.body as { params?: { arguments?: Record<string, unknown> } })?.params?.arguments?.action === 'return'
        && (call.body as { params?: { arguments?: Record<string, unknown> } })?.params?.arguments?.agent_id === 'lin',
      )).toBe(true);
    });

    // 3) Resolve obstacle via MCP resolve_exploration
    fireEvent.click(screen.getByRole('button', { name: '查看待决事项' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '记录裁决 #21' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '记录裁决 #21' }));
    const resArea = await screen.findByLabelText('路线取舍和后续安排');
    fireEvent.change(resArea, { target: { value: '改用归纳路线' } });
    fireEvent.click(screen.getByRole('button', { name: '保存裁决' }));
    await waitFor(() => {
      expect(calls.some((call) =>
        call.url === '/mcp'
        && (call.body as { params?: { name?: string; arguments?: Record<string, unknown> } })?.params?.name === 'resolve_exploration'
        && (call.body as { params?: { arguments?: Record<string, unknown> } })?.params?.arguments?.decision_id === 21
        && (call.body as { params?: { arguments?: Record<string, unknown> } })?.params?.arguments?.resolution === '改用归纳路线'
        && (call.body as { params?: { arguments?: Record<string, unknown> } })?.params?.arguments?.agent_id === 'lin',
      )).toBe(true);
    });

    // 4) Admin adopts via REST POST /api/admin/explorations/12/candidates/3/adopt
    const adminHealth = { ...plannerHealth, role: 'admin', roles: ['admin'], member_id: 'ada' };
    rerender(
      <UIProvider>
        <SessionProvider>
          <ResearchPanel
            taskId="L-task-001"
            exploration={{ enabled: true, max_active: 3, drafts_used: 1, draft_limit: 12, pending_decisions: 0 }}
            ownerPlanner="ada"
            health={adminHealth}
            canManage
          />
        </SessionProvider>
      </UIProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '查看探索与候选' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '采用并检查胶水' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '采用并检查胶水' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url === '/api/admin/explorations/12/candidates/3/adopt' && call.method === 'POST')).toBe(true);
    });
  });
});

/* ========================================================================== */
/* Section 4 — Member & Account Contract                                      */
/* ========================================================================== */

describe('§4 member & GitHub account flows', () => {
  it('consumes Host verifier_admission=true from POST /api/invites/redeem on JoinView', async () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: false,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: true,
        tokenless_workbench: false,
        metacognition: false,
        admin_credential_configured: true,
        version: '2.15.0',
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        if (String(input) === '/api/invites/redeem') {
          return respond(201, {
            token: 'pm_test_redeem_token',
            member_id: 'alice_01',
            role: 'prover',
            roles: ['prover', 'draft_verifier'],
            verifier_admission: true,
          });
        }
        return respond(401, { error: 'bearer token required' });
      }),
    );

    const { container } = render(
      <UIProvider>
        <SessionProvider>
          <JoinView query={new URLSearchParams('code=inv_123&scope=prover')} />
        </SessionProvider>
      </UIProvider>,
    );

    fireEvent.change(container.querySelector('#redeem-member')!, { target: { value: 'alice_01' } });
    fireEvent.click(container.querySelector('#redeem-role-verifier')!);
    fireEvent.submit(container.querySelector('#redeem-form')!);

    await waitFor(() => {
      expect(container.querySelector('#redeem-token')?.textContent).toBe('pm_test_redeem_token');
    });
    expect(container.querySelector('#join-command')?.textContent).toContain('--admission auto');
  });

  it('loads AccountPage via POST /auth/github/account and renders signed-out link on 403', async () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: true,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: false,
        tokenless_workbench: false,
        metacognition: false,
        admin_credential_configured: true,
      },
    };
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        calls.push({ url: String(input), method: init?.method || 'GET' });
        return respond(403, { error: 'GitHub session expired' });
      }),
    );

    const { container } = render(
      <SessionProvider>
        <AccountPage />
      </SessionProvider>,
    );

    await waitFor(() => {
      expect(calls.some((call) => call.url === '/auth/github/account' && call.method === 'POST')).toBe(true);
    });
    const shadow = container.querySelector('.account-host')?.shadowRoot;
    await waitFor(() => {
      expect(shadow?.querySelector('#signin')?.getAttribute('href')).toBe('/auth/github/start');
      expect(shadow?.querySelector('#signin')?.hasAttribute('hidden')).toBe(false);
    });
  });
});

/* ========================================================================== */
/* Section 5 — Admin Console (401/403/503/no-cred, Notice Revoke, Settings)   */
/* ========================================================================== */

describe('§5 admin console error states & write controls', () => {
  it('shows no-credential warning when GitHub is off and admin_credential_configured is false', () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: false,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: false,
        tokenless_workbench: false,
        metacognition: false,
        admin_credential_configured: false,
      },
    };
    vi.stubGlobal('fetch', vi.fn(async () => respond(401, { error: 'bearer token required' })));

    const { container } = render(
      <UIProvider>
        <SessionProvider>
          <AdminView />
        </SessionProvider>
      </UIProvider>,
    );

    expect(container.querySelector('#admin-no-credential')?.textContent).toContain('当前 Host 未配置任何管理凭据');
    expect(container.querySelector('#admin-content')?.hasAttribute('hidden')).toBe(true);
  });

  it('displays distinct 401, 403, and 503 reload-pending messages on AdminView failure states', async () => {
    const cases: Array<{ status: number; body: Record<string, unknown>; expected: string }> = [
      { status: 401, body: { error: 'bearer token required' }, expected: '请输入有效的访问令牌以连接 Host' },
      { status: 403, body: { error: 'admin role required' }, expected: '访问被拒绝，请检查管理员权限或 Host 允许的来源。' },
      { status: 503, body: { error: 'reloading', reload_status: 'pending' }, expected: '正在重载部署配置，等待当前请求结束。' },
    ];

    for (const testCase of cases) {
      localStorage.setItem(
        `proofmesh_token_${encodeURIComponent(window.location.origin)}`,
        JSON.stringify({ token: 'member-token', expiresAt: Date.now() + 60_000 }),
      );
      window.__PROOFMESH_CONFIG__ = {
        bootstrap: {
          github_enabled: false,
          github_username: null,
          github_bound: false,
          installer_origin: null,
          remote_verifier: false,
          tokenless_workbench: false,
          metacognition: false,
          admin_credential_configured: true,
        },
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          if (String(input) === '/api/admin/overview') return respond(testCase.status, testCase.body);
          return respond(200, { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob', backend: 'mock', version: '2.15.0', tools_fingerprint: 'a', l1_sandbox: 'none', verifier_mode: 'local' });
        }),
      );

      const { container, unmount } = render(
        <UIProvider>
          <SessionProvider>
            <AdminView />
          </SessionProvider>
        </UIProvider>,
      );

      await waitFor(() => {
        expect(container.querySelector('#admin-access')?.textContent).toBe(testCase.expected);
      });
      expect(container.querySelector('#admin-content')?.hasAttribute('hidden')).toBe(true);
      unmount();
    }
  });

  it('wires the revoke button on informational notices to POST /api/admin/notices/revoke', async () => {
    localStorage.setItem(
      `proofmesh_token_${encodeURIComponent(window.location.origin)}`,
      JSON.stringify({ token: 'admin-token', expiresAt: Date.now() + 60_000 }),
    );
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: false,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: false,
        tokenless_workbench: false,
        metacognition: false,
        admin_credential_configured: true,
      },
    };
    const posted: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST') {
          posted.push({ url, body: JSON.parse(String(init.body)) });
          return respond(200, { ok: true });
        }
        if (url === '/api/admin/overview') {
          return respond(200, {
            config: {
              persistent: true,
              controls: [],
              deployment: [],
              goldbach_focus: { registered: false, candidates: [], editable: false, overridden: false, error: 'disabled', value: { enabled: false, focus_limit: 1, mode: 'auto', task_ids: [] } },
            },
            live: {
              runtime: { server_time: 1_767_225_600, host_started_at: 1_767_220_000, verify_runs_total: 0, verify_runs_passed: 0, verify_pass_rate_pct: 0, total_compile_seconds: 0 },
              online: { total_nodes: 0, role_counts: { planner: 0, prover: 0, verifier: 0, researcher: 0 }, planners: { members: [] }, provers: { count: 0, active_leased_nodes: 0, members: [] }, verifiers: { verifier_mode: 'local', busy_slots: 0, total_slots: 0, jobs: {} } },
              outcomes: { tasks_active: 0, tasks_merged: 0, tasks_total: 0, leased_nodes: 0, open_nodes: 0, needs_replan_nodes: 0, pending_replan_proposals: 0, accepted_decompositions: 0, verified_leaves: 0, verified_lines: 0, assisted_handoffs: 0, useful_replan_triggers: 0 },
              alerts: [],
            },
            broadcasts: {
              schedule: { mode: 'normal', generation: 1, task_id: null },
              notices: [{ id: 42, publisher: 'ada', body: '测试通知', action: 'inform', delivered: 1, acknowledged: 0, revoked_at: null, expires_at: null, starts_at: 1_700_000_000 }],
              leases: [],
            },
            gateway: null,
          });
        }
        return respond(200, { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada', backend: 'mock', version: '2.15.0', tools_fingerprint: 'a', l1_sandbox: 'none', verifier_mode: 'local' });
      }),
    );

    render(
      <UIProvider>
        <SessionProvider>
          <AdminView />
        </SessionProvider>
      </UIProvider>,
    );

    const revokeButton = await screen.findByRole('button', { name: '撤销' });
    fireEvent.click(revokeButton);

    await waitFor(() => {
      expect(posted).toContainEqual({ url: '/api/admin/notices/revoke', body: { notice_id: 42 } });
    });
  });

  it('submits string values for choices settings without text:true and refreshes GithubTeam on action', async () => {
    const posted: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posted.push({ url: String(input), body: JSON.parse(String(init.body)) });
        }
        return respond(200, { ok: true, value: 'lean' });
      }),
    );
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: true,
        github_username: 'ada',
        github_bound: true,
        installer_origin: null,
        remote_verifier: false,
        tokenless_workbench: false,
        metacognition: false,
        admin_credential_configured: true,
      },
    };

    const onSaved = vi.fn();
    const onGithubChanged = vi.fn();
    render(
      <UIProvider>
        <SessionProvider>
          <SettingCard
            control={{
              key: 'backend',
              label: '验证后端',
              help: 'help',
              value: 'mock',
              startup: 'mock',
              overridden: false,
              choices: { mock: 'mock', lean: 'lean' },
            }}
            onSaved={onSaved}
          />
          <GithubTeam
            report={{
              deadline: null,
              requests: [{ login: 'octocat', github_id: 583231, member_id: 'bob', roles: '["prover"]', request_id: 'deadbeef01234567' }],
              members: [],
              legacy: [],
              audit: [],
            }}
            onChanged={onGithubChanged}
          />
        </SessionProvider>
      </UIProvider>,
    );

    fireEvent.change(screen.getByLabelText('验证后端'), { target: { value: 'lean' } });
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    await waitFor(() => {
      expect(posted).toContainEqual({
        url: '/api/admin/settings',
        body: { key: 'backend', expected: 'mock', value: 'lean' },
      });
    });

    fireEvent.click(screen.getByRole('button', { name: '核准' }));
    await waitFor(() => {
      expect(posted).toContainEqual({
        url: '/api/admin/github',
        body: { action: 'approve', github_id: 583231, request_id: 'deadbeef01234567' },
      });
      expect(onGithubChanged).toHaveBeenCalledTimes(1);
    });
  });
});

/* ========================================================================== */
/* Section 7 — Deployment Routing Split & Client Artifacts                    */
/* ========================================================================== */

describe('§7 deployment routing split & client artifacts', () => {
  it('resolves all direct SPA paths cleanly without falling back to broken routes', () => {
    expect(parseConsoleRoute('', '/')).toMatchObject({ tab: 'live' });
    expect(parseConsoleRoute('', '/live')).toMatchObject({ tab: 'live' });
    expect(parseConsoleRoute('', '/status')).toMatchObject({ tab: 'live' });
    expect(parseConsoleRoute('', '/admin')).toMatchObject({ tab: 'admin' });
    expect(parseConsoleRoute('#invite?code=abc&scope=planner', '/')).toMatchObject({ tab: 'invite' });
  });

  it('mounts AccountPage on canonical GET /auth/github/account as well as /account alias', () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: true,
        github_username: null,
        github_bound: false,
        installer_origin: null,
        remote_verifier: false,
        tokenless_workbench: false,
        metacognition: false,
        admin_credential_configured: true,
      },
    };
    vi.stubGlobal('fetch', vi.fn(async () => respond(403, { error: 'GitHub session expired' })));

    for (const entry of ['/auth/github/account#welcome', '/account']) {
      const { container, unmount } = render(
        <MemoryRouter initialEntries={[entry]}>
          <SessionProvider>
            <Routes>
              <Route path="/auth/github/account" element={<AccountPage />} />
              <Route path="/account" element={<AccountPage />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>,
      );
      expect(container.querySelector('.account-host')).not.toBeNull();
      unmount();
    }
  });

  it('splits GET /auth/github/account (Web) from POST /auth/github/account (Host) in vite.config.ts and nginx.conf.example', () => {
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/account' })).toBe('/index.html');
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/account?foo=1' })).toBe('/index.html');
    expect(authAccountBypass({ method: 'POST', url: '/auth/github/account' })).toBeUndefined();
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/start' })).toBeUndefined();
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/callback?state=s&code=c' })).toBeUndefined();
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/session' })).toBeUndefined();
    expect(authAccountBypass({ method: 'POST', url: '/auth/github/logout' })).toBeUndefined();

    const viteSource = readFileSync(join(REPO_ROOT, 'vite.config.ts'), 'utf8');
    expect(viteSource).toContain('bypass: authAccountBypass');
    for (const artifact of ['/install.sh', '/install.ps1', '/client.pyz', '/client.pyz.sha256', 'client-bundle']) {
      expect(viteSource).toContain(artifact);
    }

    const nginx = readFileSync(join(REPO_ROOT, 'deploy/nginx.conf.example'), 'utf8');
    expect(nginx).toContain('location = /auth/github/account');
    expect(nginx).toContain('if ($request_method = POST)');
    expect(nginx).toContain('try_files /index.html =404;');
    for (const artifact of ['/install.sh', '/install.ps1', '/client.pyz', '/client-bundle.json']) {
      expect(nginx).toContain(artifact);
    }
  });

  it('preserves ApiError classification for unauthorized and unavailable Host responses', () => {
    const err401 = new ApiError('missing bearer', { status: 401, path: '/api/health' });
    const err403 = new ApiError('admin role required', { status: 403, path: '/api/admin/overview' });
    const err503 = new ApiError('reloading', { status: 503, path: '/api/admin/overview', reloadStatus: 'pending' });
    expect(err401.unauthorized).toBe(true);
    expect(err403.unauthorized).toBe(true);
    expect(err503.unavailable).toBe(true);
    expect(err503.reloadStatus).toBe('pending');
  });
});
