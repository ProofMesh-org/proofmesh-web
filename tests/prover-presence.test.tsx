/* Tests for Prover Working / Connected online presence (ProofMesh #1093 / Host #1117). */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import {
  normalizeProverState,
  proverMemberLeasedNodes,
  proverPresenceSummary,
  sortProverMembers,
} from '../src/core/proverPresence';
import { SessionProvider } from '../src/core/session';
import { MonitorPage } from '../src/pages/MonitorPage';
import { SECRET_MARKERS, mockHost, sampleSnapshot, type Route as MockRoute } from './helpers';

function anonymousRoutes(live: unknown, extra: Record<string, MockRoute> = {}): Record<string, MockRoute> {
  const reply = { status: 200, body: live };
  return {
    'GET /api/web/bootstrap': { status: 401, body: {} },
    '/api/runtime': { body: { github_login: true, client_artifacts_hosted: true, version: '4.2.0' } },
    '/auth/github/session': { body: { login: null, bound: false } },
    '/api/cluster/live?public=1&view=online': reply,
    '/api/cluster/live?public=1&omit=leaderboards': reply,
    '/api/cluster/live?public=1&omit=tasks_summary': reply,
    '/api/cluster/live?public=1&omit=tasks_summary%2Cleaderboards': reply,
    ...extra,
  };
}

function authenticatedRoutes(live: unknown, extra: Record<string, MockRoute> = {}): Record<string, MockRoute> {
  const reply = { status: 200, body: live };
  return {
    'GET /api/web/bootstrap': {
      body: {
        github_enabled: true,
        github_username: 'octocat',
        github_bound: true,
        installer_origin: 'https://proofmesh.goldbach.tech',
      },
    },
    '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } },
    '/api/cluster/live?public=1&view=online': reply,
    '/api/cluster/live?public=1&omit=leaderboards': reply,
    '/api/cluster/live?public=1&omit=tasks_summary': reply,
    '/api/cluster/live?public=1&omit=tasks_summary%2Cleaderboards': reply,
    '/api/cluster/live?view=online': reply,
    '/api/cluster/live?omit=leaderboards': reply,
    '/api/cluster/live?omit=tasks_summary': reply,
    '/api/cluster/live?omit=tasks_summary%2Cleaderboards': reply,
    ...extra,
  };
}

/** Host #1117 wire snapshot matching `presence.rs` / `presence_pg.rs` (`pub_new` & `private_snap`). */
function presenceSnapshot() {
  const base = sampleSnapshot();
  return {
    ...base,
    online: {
      ...base.online,
      total_nodes: 12,
      window_seconds: 300,
      role_counts: { planner: 1, prover: 3, verifier: 8, researcher: 0 },
      provers: {
        count: 3,
        working_count: 2,
        connected_count: 1,
        active_leased_nodes: 3,
        members: [
          {
            member: 'secret-prover-bob',
            state: 'connected',
            active_leased_nodes: 0,
            leased_nodes: 0,
            model_id: 'claude-opus-5',
            model_tier: 'A',
            harness: 'claude-code',
            last_action: 'ping',
            last_seen_at: 1797010600,
          },
          {
            member: 'Ada',
            state: 'working',
            active_leased_nodes: 2,
            leased_nodes: 2,
            model_id: 'gpt-6.2-astra',
            model_tier: 'S',
            harness: 'codex',
            last_action: 'claim_node',
            last_seen_at: 1797010605,
          },
          {
            member: 'Cara',
            state: 'working',
            active_leased_nodes: 1,
            leased_nodes: 1,
            model_id: 'kimi-k3.1-pro',
            model_tier: 'B',
            harness: 'gemini-cli',
            last_action: 'renew_lease',
            last_seen_at: 1797010590,
          },
        ],
      },
    },
  };
}

function renderMonitorIsolated(initialPath = '/monitor') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Routes>
              <Route path="/monitor" element={<MonitorPage />} />
              <Route path="/join" element={<div>join-page</div>} />
            </Routes>
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('proverPresence helpers', () => {
  it('parses working_count and connected_count cleanly, including real zeroes', () => {
    expect(
      proverPresenceSummary({ count: 2, working_count: 0, connected_count: 2, active_leased_nodes: 0 }, 2),
    ).toEqual({
      totalCount: 2,
      workingCount: 0,
      connectedCount: 2,
      activeLeasedNodes: 0,
      hasStateBreakdown: true,
    });
  });

  it('degrades safely when legacy Host omits working_count or connected_count or sends NaN', () => {
    expect(proverPresenceSummary({ count: 5, active_leased_nodes: 3 }, 5)).toEqual({
      totalCount: 5,
      workingCount: null,
      connectedCount: null,
      activeLeasedNodes: 3,
      hasStateBreakdown: false,
    });
    expect(
      proverPresenceSummary({ count: 5, working_count: 2, connected_count: Number.NaN }),
    ).toEqual({
      totalCount: 5,
      workingCount: 2,
      connectedCount: null,
      activeLeasedNodes: null,
      hasStateBreakdown: false,
    });
  });

  it('normalizes known prover states and prefers active_leased_nodes over legacy leased_nodes', () => {
    expect(normalizeProverState('working')).toBe('working');
    expect(normalizeProverState('connected')).toBe('connected');
    expect(normalizeProverState('unknown')).toBeNull();
    expect(normalizeProverState(undefined)).toBeNull();

    expect(proverMemberLeasedNodes({ member: 'Ada', active_leased_nodes: 0, leased_nodes: 2 })).toBe(0);
    expect(proverMemberLeasedNodes({ member: 'Bob', leased_nodes: 3 })).toBe(3);
    expect(proverMemberLeasedNodes({ member: 'Cara' })).toBeNull();
  });

  it('sorts working provers before connected and legacy rows, then by leased nodes desc', () => {
    const sorted = sortProverMembers([
      { member: 'Zed', state: 'connected', active_leased_nodes: 0 },
      { member: 'Legacy', leased_nodes: 4 },
      { member: 'Cara', state: 'working', active_leased_nodes: 1 },
      { member: 'Ada', state: 'working', active_leased_nodes: 3 },
    ]);
    expect(sorted.map((row) => row.member)).toEqual(['Ada', 'Cara', 'Zed', 'Legacy']);
  });
});

describe('OnlineBadge Prover state breakdown', () => {
  it('shows working and connected counts from Host #1117 view=online without leaking members', async () => {
    mockHost(
      anonymousRoutes({
        online: {
          total_nodes: 12,
          window_seconds: 300,
          provers: {
            count: 3,
            working_count: 2,
            connected_count: 1,
            active_leased_nodes: 3,
            members: [
              { member: 'secret-prover-bob', state: 'connected', active_leased_nodes: 0 },
              { member: 'secret-prover-ada', state: 'working', active_leased_nodes: 2 },
            ],
          },
        },
      }),
    );

    window.history.pushState({}, '', '/');
    const { container } = render(<App />);

    expect(await screen.findByText('12')).toBeInTheDocument();
    expect(screen.getByText('解题中 2')).toBeInTheDocument();
    expect(screen.getByText('待命 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Prover：解题中 2，已接入待命 1')).toBeInTheDocument();
    expect(screen.getByText('近 5 分钟活跃')).toBeInTheDocument();
    for (const marker of SECRET_MARKERS) expect(container.innerHTML).not.toContain(marker);
  });

  it('handles 0 working + N connected accurately without hiding zero working count', async () => {
    mockHost(
      anonymousRoutes({
        online: {
          total_nodes: 3,
          window_seconds: 300,
          provers: { count: 3, working_count: 0, connected_count: 3, active_leased_nodes: 0, members: [] },
        },
      }),
    );

    window.history.pushState({}, '', '/');
    render(<App />);

    expect(await screen.findByText('解题中 0')).toBeInTheDocument();
    expect(screen.getByText('待命 3')).toBeInTheDocument();
  });

  it('omits breakdown on legacy Host view=online payloads without NaN or fake zeroes', async () => {
    mockHost(
      anonymousRoutes({
        online: {
          total_nodes: 8,
          window_seconds: 300,
        },
      }),
    );

    window.history.pushState({}, '', '/');
    const { container } = render(<App />);

    expect(await screen.findByText('8')).toBeInTheDocument();
    expect(screen.getByText('近 5 分钟活跃')).toBeInTheDocument();
    expect(screen.queryByText(/解题中/)).toBeNull();
    expect(screen.queryByText(/待命/)).toBeNull();
    expect(container.textContent).not.toMatch(/NaN|undefined/);
  });
});

describe('Monitor Overview Prover presence', () => {
  it('shows aggregate working/connected breakdown anonymously without leaking public snapshot members', async () => {
    mockHost(anonymousRoutes(presenceSnapshot()));
    const { container } = renderMonitorIsolated('/monitor');

    const onlinePanel = await screen.findByRole('region', { name: '在线' });
    expect(within(onlinePanel).getByText('解题中 2')).toBeInTheDocument();
    expect(within(onlinePanel).getByText('已接入待命 1')).toBeInTheDocument();
    expect(within(onlinePanel).getByText('正在证明 3 个节点')).toBeInTheDocument();
    // Privacy contract: public/anonymous view must never render online.provers.members
    expect(within(onlinePanel).queryByRole('region', { name: '在线 Prover 成员' })).toBeNull();
    for (const marker of SECRET_MARKERS) expect(container.innerHTML).not.toContain(marker);
    expect(container.innerHTML).not.toContain('Ada');
  });

  it('renders signed-in Prover member list with working/connected states and state filters', async () => {
    mockHost(authenticatedRoutes(presenceSnapshot()));
    // Resolving the session replaces the initial public snapshot with a member read.
    await act(async () => {
      renderMonitorIsolated('/monitor');
    });

    const onlinePanel = await screen.findByRole('region', { name: '在线' });
    expect(within(onlinePanel).getByText('解题中 2')).toBeInTheDocument();
    expect(within(onlinePanel).getByText('已接入待命 1')).toBeInTheDocument();

    const membersSection = within(onlinePanel).getByRole('region', { name: '在线 Prover 成员' });
    expect(within(membersSection).getByText('共 3 位')).toBeInTheDocument();

    const table = within(membersSection).getByRole('region', { name: '在线 Prover 成员列表' });
    const rows = () => within(table).getAllByRole('row').slice(1);
    // Working provers sorted first (Ada: 2 leases, Cara: 1 lease), then connected (secret-prover-bob: 0)
    expect(rows().map((row) => within(row).getAllByRole('cell')[0].textContent)).toEqual([
      'Ada',
      'Cara',
      'secret-prover-bob',
    ]);
    expect(within(rows()[0]).getByText('解题中')).toBeInTheDocument();
    expect(within(rows()[0]).getAllByRole('cell')[2]).toHaveTextContent('2');
    expect(within(rows()[2]).getByText('已接入待命')).toBeInTheDocument();
    expect(within(rows()[2]).getAllByRole('cell')[2]).toHaveTextContent('0');

    // Filter to working only
    const workingFilter = within(membersSection).getByRole('button', { name: /解题中/ });
    fireEvent.click(workingFilter);
    expect(workingFilter).toHaveAttribute('aria-pressed', 'true');
    expect(rows().map((row) => within(row).getAllByRole('cell')[0].textContent)).toEqual(['Ada', 'Cara']);

    // Filter to connected only
    const connectedFilter = within(membersSection).getByRole('button', { name: /已接入待命/ });
    fireEvent.click(connectedFilter);
    expect(connectedFilter).toHaveAttribute('aria-pressed', 'true');
    expect(rows().map((row) => within(row).getAllByRole('cell')[0].textContent)).toEqual(['secret-prover-bob']);

    // Reset back to all
    fireEvent.click(within(membersSection).getByRole('button', { name: /全部/ }));
    expect(rows()).toHaveLength(3);
  });

  it('falls back cleanly on legacy Host snapshots without state or working/connected counts', async () => {
    const legacy = sampleSnapshot();
    mockHost(authenticatedRoutes(legacy));
    const { container } = renderMonitorIsolated('/monitor');

    const onlinePanel = await screen.findByRole('region', { name: '在线' });
    expect(within(onlinePanel).queryByLabelText('Prover 在线状态分布')).toBeNull();
    expect(within(onlinePanel).getByText('正在证明 28 个节点')).toBeInTheDocument();

    // Signed-in member table still renders with legacy '在线' badge and leased_nodes fallback, without state filters
    const membersSection = within(onlinePanel).getByRole('region', { name: '在线 Prover 成员' });
    expect(within(membersSection).queryByRole('group', { name: '按 Prover 状态筛选' })).toBeNull();
    expect(within(membersSection).getByText('secret-prover-bob')).toBeInTheDocument();
    expect(within(membersSection).getByText('在线')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/NaN|undefined/);
  });
});

describe('Monitor Leaderboard Prover state tags', () => {
  it('shows working and connected badges beside online leaderboard members on Host #1117', async () => {
    const snap = presenceSnapshot();
    (snap as Record<string, unknown>).leaderboards = {
      ...(snap.leaderboards as Record<string, unknown>),
      members: [
        { member: 'Ada', online: true },
        { member: 'secret-prover-bob', online: true },
        { member: 'OfflineUser', online: false },
      ],
    };

    const row = (member: string, score: number) => ({
      member,
      total_score: score,
      share_pct: 33.3,
      verified_leaves: 10,
      accepted_decompositions: 2,
      assisted_handoffs: 1,
      research_events: 0,
      active_minutes: 60,
      verify_calls: 12,
      research_self_reported_tokens: 0,
      self_reported_tokens: 1000,
    });

    mockHost(
      authenticatedRoutes(snap, {
        '/api/leaderboard': {
          body: {
            tasks_total: 10,
            tasks_merged: 2,
            members: [row('Ada', 200), row('secret-prover-bob', 150), row('OfflineUser', 100)],
          },
        },
      }),
    );

    renderMonitorIsolated('/monitor?tab=leaderboard');
    const adaCell = (await screen.findByTitle('Ada · 在线')).closest('td')!;
    expect(within(adaCell).getByText('解题中')).toBeInTheDocument();

    const bobCell = screen.getByTitle('secret-prover-bob · 在线').closest('td')!;
    expect(within(bobCell).getByText('已接入待命')).toBeInTheDocument();

    const offlineCell = screen.getByTitle('OfflineUser · 离线').closest('td')!;
    expect(within(offlineCell).queryByText('解题中')).toBeNull();
    expect(within(offlineCell).queryByText('已接入待命')).toBeNull();
  });
});
