/**
 * Regression suite for ProofMesh-org/proofmesh-web#66.
 *
 * 「登录后打开 /#live，首屏 1–4 秒后整个视图会卸载重建一次：磁贴动画重播、
 * 数字先清空再填回、顶部从访问令牌表单变成 GitHub 账号。」
 *
 * 根因：首屏身份（GitHub cookie / 存储令牌）由异步 bootstrap 解析。旧外壳用
 * `key={authEpoch}:{connected ? 'auth' : 'anon'}` 包裹 #console-view，首帧按
 * 匿名渲染，身份到达后 connected 变 true 触发 key 变化，整棵 live 子树被卸载
 * 重建；Masthead 的 showAuthForm 只看 bootstrap.github_enabled（默认 false），
 * 也会先渲染令牌表单再换成 GitHub 账号。
 *
 * 本套用例从外壳（App / ConsoleApp）层面钉住修法：
 *   1. 登录态身份异步恢复时 live 视图只挂载一次，主容器 DOM 节点不更换；
 *   2. 会话未就绪时 Masthead 不渲染「访问令牌」表单，也不先表单后账号；
 *   3. 令牌稍后出现（显式提交）同样不卸载重建 live 主容器；
 *   4. 匿名路径不回归：无令牌时仍正常渲染 live 并请求匿名公开快照；
 *   5. 预注入 bootstrap 的首帧行为不变（立即渲染 live，不出现会话骨架）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useSession } from '../src/core/session';

const probes = vi.hoisted(() => ({ liveMounts: 0, liveUnmounts: 0 }));

/* 用包一层的探针组件统计 live 视图的挂载/卸载次数，内部仍渲染真实视图。 */
vi.mock('../src/features/live/LiveView', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/features/live/LiveView')>();
  const React = await import('react');
  const Probe = (props: { sub: string }) => {
    React.useEffect(() => {
      probes.liveMounts += 1;
      return () => {
        probes.liveUnmounts += 1;
      };
    }, []);
    return React.createElement(actual.LiveView, props);
  };
  return { ...actual, LiveView: Probe };
});

import App from '../src/App';
import { BOOTSTRAP_DEFAULTS, SessionProvider } from '../src/core/session';

const HOST_ORIGIN = window.location.origin;
const originalResizeObserver = globalThis.ResizeObserver;
const originalMatchMedia = window.matchMedia;

function respond(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** 首屏快照：字段与 Host GET /api/cluster/live 的公开形态一致。 */
function liveSnapshot() {
  return {
    online: {
      total_nodes: 3,
      role_counts: { planner: 1, prover: 1, verifier: 1, researcher: 0 },
      planners: { members: [{ member: 'ada' }] },
      provers: {
        count: 1,
        active_leased_nodes: 1,
        members: [{ member: 'bob', model_id: 'gpt-6.2-astra', model_tier: 'S', leased_nodes: 1 }],
      },
      verifiers: { verifier_mode: 'remote', busy_slots: 1, total_slots: 4, jobs: { QUEUED: 0 } },
    },
    outcomes: {
      tasks_merged: 1,
      tasks_total: 2,
      open_nodes: 3,
      verified_leaves: 4,
      accepted_decompositions: 1,
      verified_lines: 100,
      assisted_handoffs: 0,
      useful_replan_triggers: 0,
    },
    runtime: {
      version: '2.15.0',
      server_time: 1_767_225_600,
      host_started_at: 1_767_222_000,
      backend: 'lean',
      verify_runs_total: 10,
      verify_runs_passed: 9,
      verify_pass_rate_pct: 90,
      total_compile_seconds: 120,
    },
    tokens: { self_reported_input: 1000, self_reported_output: 500, self_reported_exploration: 200, self_reported_total: 1700 },
    leaderboards: { members: [], verifiers: [], models: [], harnesses: [], scoring_formula: 'score = 4*leaves' },
    recent_activity: { recent_notes_count: 0, recent_notes: [], recent_completions: [], recent_verifications: [] },
    tasks_summary: [],
    alerts: [],
    model_tiers_summary: { labels: {}, examples: {}, sources: [] },
  };
}

const HEALTH = {
  ok: true,
  backend: 'mock',
  version: '2.15.0',
  tools_fingerprint: 'a',
  l1_sandbox: 'none',
  verifier_mode: 'remote',
  role: 'prover',
  roles: ['prover'],
  member_id: 'proofsmith',
};

/**
 * 装一个可推迟 bootstrap 应答的 fetch：`/api/web/bootstrap` 在测试显式放行前
 * 一直挂着，精确复现「首屏已渲染、身份 1–4 秒后才到」的生产时序。
 */
function installFetch(bootstrap: () => Promise<Response>) {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === '/api/web/bootstrap') return bootstrap();
    if (url === '/api/site-notices') return respond(200, { notices: [] });
    if (url === '/api/cluster/live' || url === '/api/cluster/live?public=1') {
      return respond(200, liveSnapshot());
    }
    if (url === '/api/health') return respond(200, HEALTH);
    if (url === '/api/models/tiers') return respond(200, { tiers: {} });
    return respond(404, { error: 'not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

function githubIdentity() {
  return {
    ...BOOTSTRAP_DEFAULTS,
    github_enabled: true,
    github_username: 'proofsmith',
    github_bound: true,
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
  window.history.replaceState(null, '', '/#live');
  probes.liveMounts = 0;
  probes.liveUnmounts = 0;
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
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
  globalThis.ResizeObserver = originalResizeObserver;
  window.history.replaceState(null, '', '/');
});

describe('#66 登录态首屏不整块重建', () => {
  it('GitHub 身份异步到达时 live 主容器只挂载一次、DOM 节点不更换', async () => {
    const gate = deferred<Response>();
    installFetch(() => gate.promise);

    const { container } = render(<App />);

    /* 身份未就绪：外壳已渲染，但不挂载 live 视图、也不渲染令牌表单。 */
    expect(container.querySelector('.console-skeleton')).not.toBeNull();
    expect(container.querySelector('#console-view')?.getAttribute('data-session')).toBe('pending');
    expect(container.querySelector('#live-board')).toBeNull();
    expect(probes.liveMounts).toBe(0);
    const consoleView = container.querySelector('#console-view');

    await act(async () => {
      gate.resolve(respond(200, githubIdentity()));
    });

    await waitFor(() => expect(container.querySelector('#live-board')).not.toBeNull());
    const board = container.querySelector('#live-board');
    /* 身份就绪：视图首次挂载（不是重建），账号 chip 就位，骨架消失。 */
    expect(probes.liveMounts).toBe(1);
    expect(probes.liveUnmounts).toBe(0);
    expect(container.querySelector('.console-skeleton')).toBeNull();
    expect(container.querySelector('#console-view')).toBe(consoleView);
    expect(container.querySelector('#console-view')?.getAttribute('data-session')).toBe('ready');
    expect(container.querySelector('#github-username')?.textContent).toBe('proofsmith');

    /* 数据落位后主容器仍是同一个节点：没有卸载重建，磁贴动画不会重播。 */
    await waitFor(() => expect(container.querySelector('#host-mode')?.textContent).toContain('远程验证'));
    expect(container.querySelector('#live-board')).toBe(board);
    expect(probes.liveMounts).toBe(1);
    expect(probes.liveUnmounts).toBe(0);
  });

  it('会话未就绪时不渲染访问令牌表单，就绪后直接呈现 GitHub 账号', async () => {
    const gate = deferred<Response>();
    installFetch(() => gate.promise);

    const { container } = render(<App />);
    /* 未就绪期间不渲染令牌表单，也不渲染 GitHub 入口：只有一个稳定占位。 */
    expect(container.querySelector('#auth')).toBeNull();
    expect(container.querySelector('#github-login')).toBeNull();
    expect(container.querySelector('#auth-pending')).not.toBeNull();

    await act(async () => {
      gate.resolve(respond(200, githubIdentity()));
    });

    await waitFor(() => expect(container.querySelector('.github-account')).not.toBeNull());
    /* 令牌表单在整个过程中从未出现（占位被账号 chip 原位替换）。 */
    expect(container.querySelector('#auth')).toBeNull();
    expect(container.querySelector('#auth-pending')).toBeNull();
    expect(container.querySelector('#github-username')?.textContent).toBe('proofsmith');
  });

  it('身份经 /api/web/bootstrap → /api/runtime 回退链恢复时也只挂载一次', async () => {
    /* 生产 Host 尚未实现 GET /api/web/bootstrap（401/404），身份来自回退链：
       /api/runtime 的 github_login + /auth/github/session 的 cookie 会话。 */
    const gate = deferred<void>();
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        calls.push(url);
        if (url === '/api/web/bootstrap') return respond(401, { error: 'bearer token required' });
        if (url === '/api/runtime') {
          await gate.promise;
          return respond(200, {
            version: '2.15.0',
            auth_required: true,
            github_login: true,
            public_dashboard: true,
            verifier_mode: 'remote',
            client_artifacts_hosted: false,
          });
        }
        if (url === '/api/models/tiers') return respond(200, { tiers: {} });
        if (url === '/api/cluster/live?public=1') return respond(200, liveSnapshot());
        if (url === '/api/cluster/live') return respond(200, liveSnapshot());
        if (url === '/api/site-notices') return respond(200, { notices: [] });
        if (url === '/api/health') return respond(200, HEALTH);
        if (url === '/auth/github/session') return respond(200, { login: 'proofsmith', bound: true });
        return respond(404, { error: 'not found' });
      }),
    );

    const { container } = render(<App />);
    expect(container.querySelector('#live-board')).toBeNull();
    expect(container.querySelector('#auth')).toBeNull();
    expect(probes.liveMounts).toBe(0);

    await act(async () => {
      gate.resolve();
    });

    await waitFor(() => expect(container.querySelector('#live-board')).not.toBeNull());
    await waitFor(() => expect(container.querySelector('#github-username')?.textContent).toBe('proofsmith'));
    expect(calls).toContain('/api/runtime');
    expect(calls).toContain('/auth/github/session');
    expect(probes.liveMounts).toBe(1);
    expect(probes.liveUnmounts).toBe(0);
    expect(container.querySelector('#auth')).toBeNull();
  });

  it('令牌稍后出现（显式提交）不卸载重建 live 主容器', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: { ...BOOTSTRAP_DEFAULTS } };
    installFetch(async () => respond(200, githubIdentity()));

    const { container } = render(<App />);
    await waitFor(() => expect(container.querySelector('#live-board')).not.toBeNull());
    const board = container.querySelector('#live-board');
    expect(probes.liveMounts).toBe(1);

    fireEvent.change(container.querySelector<HTMLInputElement>('#token')!, {
      target: { value: 'pm_member_token' },
    });
    fireEvent.submit(container.querySelector<HTMLFormElement>('#auth')!);

    /* 令牌从无到有：身份徽标出现、令牌落盘，但主容器没有被 key 掉重建。 */
    await waitFor(() =>
      expect(container.querySelector('#identity .badge')?.textContent).toContain('prover'),
    );
    await waitFor(() =>
      expect(localStorage.getItem(`proofmesh_token_${encodeURIComponent(HOST_ORIGIN)}`)).toContain(
        'pm_member_token',
      ),
    );
    expect(container.querySelector('#live-board')).toBe(board);
    expect(probes.liveMounts).toBe(1);
    expect(probes.liveUnmounts).toBe(0);
  });

  it('匿名（无令牌）仍正常渲染 live，并请求匿名公开快照', async () => {
    const calls = installFetch(async () =>
      respond(200, { ...BOOTSTRAP_DEFAULTS, github_enabled: true, github_username: null, github_bound: false }),
    );

    const { container } = render(<App />);
    /* 首帧：GitHub 模式下的匿名访客也不会先看到令牌表单。 */
    expect(container.querySelector('#auth')).toBeNull();
    expect(container.querySelector('#auth-pending')).not.toBeNull();
    /* 骨架只是过渡：匿名访客同样在 bootstrap 解析后进入 live，不需要令牌。 */
    await waitFor(() => expect(container.querySelector('#live-board')).not.toBeNull());
    await waitFor(() => expect(container.querySelector('#value-live-provers')?.textContent).toBe('3'));

    expect(calls).toContain('/api/cluster/live?public=1');
    expect(probes.liveMounts).toBe(1);
    expect(container.querySelector('.console-skeleton')).toBeNull();
    /* 匿名访客仍看到 GitHub 登录入口；没有令牌表单。 */
    expect(container.querySelector('#github-login')).not.toBeNull();
    expect(container.querySelector('#auth')).toBeNull();
  });

  it('令牌模式的匿名访客在就绪后仍然看到访问令牌表单', async () => {
    installFetch(async () => respond(200, { ...BOOTSTRAP_DEFAULTS, github_enabled: false }));

    const { container } = render(<App />);
    await waitFor(() => expect(container.querySelector('#auth')).not.toBeNull());
    expect(container.querySelector('#github-login')).toBeNull();
    expect(container.querySelector('#live-board')).not.toBeNull();
    expect(probes.liveMounts).toBe(1);
  });

  it('预注入 bootstrap 时首帧直接渲染 live，不出现会话骨架', () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        ...BOOTSTRAP_DEFAULTS,
        github_enabled: true,
        github_bound: true,
        github_username: 'proofsmith',
      },
    };
    installFetch(async () => respond(200, githubIdentity()));

    const { container } = render(<App />);
    /* 部署方预注入配置时身份在第一帧就确定：没有骨架、没有占位。 */
    expect(container.querySelector('.console-skeleton')).toBeNull();
    expect(container.querySelector('#auth-pending')).toBeNull();
    expect(container.querySelector('#live-board')).not.toBeNull();
    expect(container.querySelector('#github-username')?.textContent).toBe('proofsmith');
    expect(probes.liveMounts).toBe(1);
  });
});

describe('#66 sessionReady 语义', () => {
  it('bootstrap 解析失败也会放行（不会永远停在骨架）', async () => {
    installFetch(async () => respond(401, { error: 'bearer token required' }));
    const { container } = render(<App />);
    await waitFor(() => expect(container.querySelector('#live-board')).not.toBeNull());
    expect(container.querySelector('.console-skeleton')).toBeNull();
  });

  it('就绪后 reloadBootstrap 不会把会话打回未就绪（骨架不重现）', async () => {
    const gate = deferred<Response>();
    installFetch(() => gate.promise);

    const seen: boolean[] = [];
    function Probe() {
      const { sessionReady, reloadBootstrap } = useSession();
      seen.push(sessionReady);
      return (
        <button id="reload-bootstrap" type="button" onClick={reloadBootstrap}>
          {String(sessionReady)}
        </button>
      );
    }

    const { container } = render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );
    const reload = () => container.querySelector<HTMLButtonElement>('#reload-bootstrap')!;
    expect(reload().textContent).toBe('false');

    await act(async () => {
      gate.resolve(respond(200, githubIdentity()));
    });
    await waitFor(() => expect(reload().textContent).toBe('true'));

    /* 手工重载 bootstrap：bootstrapReady 会回到 false，但 sessionReady 单调保持。 */
    fireEvent.click(reload());
    await waitFor(() => expect(reload().textContent).toBe('true'));
    expect(seen.slice(seen.indexOf(true))).not.toContain(false);
  });
});
