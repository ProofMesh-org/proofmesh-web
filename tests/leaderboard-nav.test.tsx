import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { CreditMember, Leaderboard } from '../src/api/types';
import { writeStoredToken } from '../src/core/session';
import { mockHost, sampleSnapshot, type Route } from './helpers';

function makeMembers(count: number): CreditMember[] {
  return Array.from({ length: count }, (_, idx) => ({
    member: `contributor-${String(idx + 1).padStart(2, '0')}`,
    verified_leaves: 20 - idx,
    accepted_decompositions: 3,
    assisted_handoffs: 2,
    active_minutes: 120 - idx * 5,
    self_reported_tokens: 10_000 * (count - idx),
    research_events: 0,
    verify_calls: 15 - idx,
    research_self_reported_tokens: 0,
    total_score: Number((100 - idx * 3.5).toFixed(2)),
    share_pct: Number(((count - idx) * 2.5).toFixed(1)),
    online: idx % 2 === 0,
  }));
}

function sampleBoard(overrides: Partial<Leaderboard> = {}): Leaderboard {
  return {
    scoring_source: 'proofmesh-points',
    tasks_total: 42,
    tasks_merged: 18,
    members: makeMembers(12),
    scoring_formula: 'dynamic pool v1',
    historical_available: true,
    historical_members_total: 24,
    ...overrides,
  };
}

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

function authedHost(extra: Record<string, Route> = {}) {
  writeStoredToken('tok-member');
  return mockHost({
    'GET /api/web/bootstrap': {
      body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: 'https://host.example' },
    },
    '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } },
    '/api/cluster/live?view=online': { body: sampleSnapshot() },
    '/api/cluster/live?omit=tasks_summary': { body: sampleSnapshot() },
    '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
    '/api/leaderboard': { body: sampleBoard() },
    '/api/leaderboard?limit=10': { body: sampleBoard({ members: makeMembers(10), members_total: 12 }) },
    '/api/leaderboard?scope=historical': {
      body: sampleBoard({
        scoring_source: 'legacy',
        members: [
          {
            member: 'legacy-hero',
            verified_leaves: 99,
            accepted_decompositions: 12,
            assisted_handoffs: 8,
            active_minutes: 640,
            self_reported_tokens: 500_000,
            research_events: 0,
            verify_calls: 120,
            research_self_reported_tokens: 0,
            total_score: 412,
            share_pct: 55.2,
          },
        ],
      }),
    },
    ...extra,
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__PROOFMESH_CONFIG__;
});

describe('top-level leaderboard navigation and home preview (#346)', () => {
  it('promotes 排行榜 into primary navigation and navigates directly from HomePage', async () => {
    authedHost();
    renderAt('/');

    const nav = screen.getByRole('navigation', { name: '主导航' });
    const navLink = within(nav).getByRole('link', { name: '排行榜' });
    expect(navLink).toHaveAttribute('href', '/leaderboard');

    fireEvent.click(navLink);
    expect(await screen.findByRole('heading', { level: 1, name: '排行榜' })).toBeInTheDocument();
    await waitFor(() => expect(location.pathname).toBe('/leaderboard'));
    expect(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('link', { name: '排行榜' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(await screen.findByText('contributor-01')).toBeInTheDocument();
  });

  it('shows Top 10 preview on HomePage with consistent ranks/scores and opens full board on click', async () => {
    authedHost();
    renderAt('/');

    const section = screen.getByRole('heading', { level: 2, name: '贡献排行榜' }).closest('section') as HTMLElement;
    expect(await within(section).findByText('S1 动态积分榜 · 前 10 名')).toBeInTheDocument();

    const table = within(section).getByRole('table', { name: '贡献榜前 10 名' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(10);
    expect(within(rows[0]).getByText('1')).toBeInTheDocument();
    expect(within(rows[0]).getByText('contributor-01')).toBeInTheDocument();
    expect(within(rows[0]).getByText('100')).toBeInTheDocument();
    expect(within(rows[9]).getByText('10')).toBeInTheDocument();
    expect(within(rows[9]).getByText('contributor-10')).toBeInTheDocument();
    expect(within(rows[9]).getByText('68.5')).toBeInTheDocument();
    expect(within(table).queryByText('contributor-11')).not.toBeInTheDocument();
    expect(within(section).getByText('共 12 位贡献者')).toBeInTheDocument();

    fireEvent.click(within(section).getByRole('link', { name: '查看完整榜单' }));
    expect(await screen.findByRole('heading', { level: 1, name: '排行榜' })).toBeInTheDocument();
    await waitFor(() => expect(location.pathname).toBe('/leaderboard'));

    const fullBoard = (await screen.findByRole('heading', { level: 2, name: '贡献者排行榜' })).closest('section') as HTMLElement;
    const firstRow = (await within(fullBoard).findByText('contributor-01')).closest('tr') as HTMLElement;
    expect(within(firstRow).getByText('1')).toBeInTheDocument();
    expect(within(firstRow).getByText('100')).toBeInTheDocument();

    // Switching to historical board works on /leaderboard
    fireEvent.click(within(fullBoard).getByRole('button', { name: /历史总贡献榜/ }));
    expect(await within(fullBoard).findByText('legacy-hero')).toBeInTheDocument();
  });

  it('preserves legacy /monitor?tab=leaderboard route and filters alongside /leaderboard', async () => {
    authedHost();
    renderAt('/monitor?tab=leaderboard');

    expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 2, name: '贡献者排行榜' })).toBeInTheDocument();
    expect(await screen.findByText('contributor-01')).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('link', { name: '监控' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('does not fetch or leak named rankings on HomePage for anonymous visitors while keeping leaderboard entry active', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': { status: 401, body: { error: 'bearer token required' } },
      '/api/runtime': { body: { github_login: true, version: '4.8.1' } },
      '/auth/github/session': { body: { login: null, bound: false } },
      '/api/cluster/live?public=1&view=online': { body: sampleSnapshot() },
      '/api/cluster/live?public=1&omit=tasks_summary': { body: sampleSnapshot() },
      '/api/leaderboard': { body: sampleBoard() },
    '/api/leaderboard?limit=10': { body: sampleBoard({ members: makeMembers(10), members_total: 12 }) },
    });
    renderAt('/');

    const section = screen.getByRole('heading', { level: 2, name: '贡献排行榜' }).closest('section') as HTMLElement;
    expect(await within(section).findByText('登录后查看当前赛季贡献榜前 10 名。')).toBeInTheDocument();
    expect(within(section).queryByText('contributor-01')).not.toBeInTheDocument();
    expect(within(section).getByRole('link', { name: '使用 GitHub 登录' })).toHaveAttribute(
      'href',
      '/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome',
    );
    expect(within(section).getByRole('link', { name: '查看完整榜单' })).toHaveAttribute('href', '/leaderboard');
    expect(calls.some((call) => call.path.startsWith('/api/leaderboard'))).toBe(false);
  });

  it('gates GitHub-signed-in but unbound visitors without disclosing named rankings', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'newbie', github_bound: false, installer_origin: null },
      },
      '/api/cluster/live?public=1&view=online': { body: sampleSnapshot() },
      '/api/leaderboard': { body: sampleBoard() },
    '/api/leaderboard?limit=10': { body: sampleBoard({ members: makeMembers(10), members_total: 12 }) },
    });
    renderAt('/');

    const section = screen.getByRole('heading', { level: 2, name: '贡献排行榜' }).closest('section') as HTMLElement;
    expect(
      await within(section).findByText('GitHub 已登录为 newbie，绑定成员身份后可查看贡献排名。'),
    ).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: '完成加入团队' })).toHaveAttribute('href', '/account');
    expect(within(section).queryByText('contributor-01')).not.toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/leaderboard'))).toBe(false);
  });

  it('handles 403 unauthorized, empty board, and failed fetch while keeping /leaderboard link usable', async () => {
    // 1. 403 from /api/leaderboard
    authedHost({
      '/api/leaderboard?limit=10': { status: 403, body: { error: 'member role required' } },
    });
    const first = renderAt('/');
    const sec1 = screen.getByRole('heading', { level: 2, name: '贡献排行榜' }).closest('section') as HTMLElement;
    expect(await within(sec1).findByText('登录后查看当前赛季贡献榜前 10 名。')).toBeInTheDocument();
    expect(within(sec1).getByRole('link', { name: '查看完整榜单' })).toHaveAttribute('href', '/leaderboard');
    first.unmount();

    // 2. Empty leaderboard
    authedHost({
      '/api/leaderboard?limit=10': { body: sampleBoard({ members: [] }) },
    });
    const second = renderAt('/');
    const sec2 = screen.getByRole('heading', { level: 2, name: '贡献排行榜' }).closest('section') as HTMLElement;
    expect(await within(sec2).findByText('当前榜单暂无入账记录。')).toBeInTheDocument();
    expect(within(sec2).getByRole('link', { name: '查看完整榜单' })).toHaveAttribute('href', '/leaderboard');
    second.unmount();

    // 3. Transient failure + retry
    let attempts = 0;
    authedHost({
      '/api/leaderboard?limit=10': () => {
        attempts += 1;
        return attempts === 1
          ? { status: 503, body: { error: 'upstream busy' } }
          : { body: sampleBoard({ members: makeMembers(2) }) };
      },
    });
    renderAt('/');
    const sec3 = screen.getByRole('heading', { level: 2, name: '贡献排行榜' }).closest('section') as HTMLElement;
    expect(await within(sec3).findByRole('alert')).toHaveTextContent('暂时无法读取排行榜：upstream busy');
    expect(within(sec3).getByRole('link', { name: '查看完整榜单' })).toHaveAttribute('href', '/leaderboard');
    fireEvent.click(within(sec3).getByRole('button', { name: '重试' }));
    expect(await within(sec3).findByText('contributor-01')).toBeInTheDocument();
  });

  it.each([
    [500, { error: 'upstream error' }],
    [429, { error: 'rate limited' }],
  ])(
    'clears stale HomePage rankings after 200 → 403 so a subsequent %i never resurrects old members, then recovers on fresh 200',
    async (transientStatus, transientBody) => {
      let step = 0;
      authedHost({
        '/api/leaderboard?limit=10': () => {
          step += 1;
          if (step === 1) return { status: 200, body: sampleBoard({ members: makeMembers(3) }) };
          if (step === 2) return { status: 403, body: { error: 'member access revoked' } };
          if (step === 3) return { status: transientStatus, body: transientBody };
          return {
            status: 200,
            body: sampleBoard({
              members: [
                {
                  ...makeMembers(1)[0],
                  member: 'fresh-leader',
                  total_score: 250,
                },
              ],
            }),
          };
        },
      });

      renderAt('/');
      const section = screen.getByRole('heading', { level: 2, name: '贡献排行榜' }).closest('section') as HTMLElement;
      expect(await within(section).findByText('contributor-01')).toBeInTheDocument();

      // 2nd read via visibilitychange returns 403: must hide and drop cached named rows
      document.dispatchEvent(new Event('visibilitychange'));
      expect(await within(section).findByText('登录后查看当前赛季贡献榜前 10 名。')).toBeInTheDocument();
      expect(within(section).queryByText('contributor-01')).not.toBeInTheDocument();

      // 3rd read returns 500 or 429: stale rows MUST NOT reappear
      document.dispatchEvent(new Event('visibilitychange'));
      expect(await within(section).findByRole('alert')).toHaveTextContent('暂时无法读取排行榜');
      expect(within(section).queryByText('contributor-01')).not.toBeInTheDocument();
      expect(within(section).queryByText('contributor-02')).not.toBeInTheDocument();

      // 4th read via explicit retry returns fresh 200: recovers cleanly
      fireEvent.click(within(section).getByRole('button', { name: '重试' }));
      expect(await within(section).findByText('fresh-leader')).toBeInTheDocument();
      expect(within(section).queryByText('contributor-01')).not.toBeInTheDocument();
    },
  );
});
