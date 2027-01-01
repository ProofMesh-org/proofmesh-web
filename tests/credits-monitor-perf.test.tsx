import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { MarkdownBody } from '../src/components/MarkdownPreview';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { VerificationsCreditsTab } from '../src/features/workbench/VerificationsCreditsTab';
import { MonitorPage } from '../src/pages/MonitorPage';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost } from './helpers';

function renderAt(initialPath: string, element: React.ReactNode) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <SessionProvider>
            <ToastProvider>
              <ConfirmProvider>
                <Routes>
                  <Route path="/workbench/:taskId" element={element} />
                  <Route path="/monitor" element={element} />
                </Routes>
              </ConfirmProvider>
            </ToastProvider>
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: [initialPath] },
  );
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('credits lazy markdown & monitor memoized panels', () => {
  it('renders raw attribution markdown immediately and switches to lazy-loaded preview cleanly', async () => {
    writeStoredToken('pm-test-planner');
    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: false,
          capabilities: ['tasks', 'planner', 'mcp'],
          remote_verifier: true,
        },
      },
      'GET /api/health': {
        body: {
          ok: true,
          role: 'planner',
          roles: ['planner', 'prover'],
          member_id: 'ada',
        },
      },
      'GET /api/tasks/T-credits?include_proofs=0': {
        body: {
          task_id: 'T-credits',
          module_name: 'CreditsPerf',
          status: 'ACTIVE',
          backend: 'lean4',
          owner_planner: 'ada',
          co_planners: [],
          priority: 50,
          tags: [],
          dispatch_enabled: true,
          server_time: 1700000000,
          nodes: [
            {
              node_id: 'N-root',
              parent_node_id: null,
              status: 'VERIFIED',
              statement: 'theorem t : True',
              depends_on: [],
              version: 1,
            },
          ],
        },
      },
      'GET /api/tasks/T-credits?include_proofs=1': {
        body: {
          task_id: 'T-credits',
          module_name: 'CreditsPerf',
          status: 'ACTIVE',
          backend: 'lean4',
          owner_planner: 'ada',
          co_planners: [],
          priority: 50,
          tags: [],
          dispatch_enabled: true,
          server_time: 1700000000,
          nodes: [
            {
              node_id: 'N-root',
              parent_node_id: null,
              status: 'VERIFIED',
              statement: 'theorem t : True',
              depends_on: [],
              version: 1,
            },
          ],
        },
      },
      'GET /api/tasks/T-credits/credits': {
        body: {
          task_id: 'T-credits',
          attribution_markdown: '## 贡献致谢清单\n\n- **ada**：1 个已验证叶子',
          contributors: [
            {
              contributor: 'ada',
              model_id: 'gemini-3-pro',
              model_family: 'gemini',
              harness: 'antigravity',
              harness_version: '1.0',
              verified_leaves: 1,
              decompositions: 0,
            },
          ],
        },
      },
    });

    renderAt('/workbench/T-credits?tab=verifications', <WorkbenchPage />);
    expect(await screen.findByText(/## 贡献致谢清单/)).toBeVisible();

    const search = screen.getByPlaceholderText('搜索贡献者、模型或 Harness…');
    fireEvent.change(search, { target: { value: 'antigravity' } });
    expect(screen.getByText('gemini-3-pro')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    expect(await screen.findByRole('heading', { name: '贡献致谢清单' })).toBeVisible();
    expect(screen.queryByText(/## 贡献致谢清单/)).toBeNull();
  });

  it('keeps model tier catalog and leaderboard efficiency panels interactive across input & filter toggles', async () => {
    writeStoredToken('pm-test-prover');
    const liveSnapshot = {
      runtime: { version: '4.8.1', server_time: 1700000000 },
      online: {
        total_nodes: 2,
        provers: { count: 1, members: [{ member: 'ada', state: 'working' }] },
      },
      outcomes: { tasks_total: 10, tasks_merged: 4, verified_leaves: 20 },
      leaderboards: {
        members: [{ member: 'ada', online: true }],
        models: [{ model_id: 'gemini-3-pro', model_tier: 'S', verified_leaves: 12 }],
        harnesses: [{ harness: 'antigravity', verified_leaves: 12 }],
      },
      recent_activity: {
        recent_completions: [{ task_id: 'T-1', outcome: 'VERIFIED', model_id: 'gemini-3-pro' }],
        recent_verifications: [{ run_id: 7, ok: true, tier: 'L1', duration_ms: 1200 }],
      },
    };
    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: false,
          capabilities: ['live', 'tiers', 'tasks'],
        },
      },
      'GET /api/health': {
        body: {
          ok: true,
          role: 'prover',
          roles: ['prover'],
          member_id: 'ada',
        },
      },
      'GET /api/cluster/live?omit=tasks_summary,leaderboards': { body: liveSnapshot },
      'GET /api/cluster/live?omit=tasks_summary': { body: liveSnapshot },
      'GET /api/cluster/live': { body: liveSnapshot },
      'GET /api/models/tiers': {
        body: {
          tiers: {
            S: { label: '前沿', models: ['gemini-3-pro'] },
          },
        },
      },
      'GET /api/dispatch/queue': {
        body: {
          caller_tier: 'S',
          blocked_by_min_tier: 0,
          paused_count: 0,
          queue: [
            {
              task_id: 'T-1',
              node_id: 'N-1',
              priority: 100,
              active_leased_in_task: 0,
              deps_ready: true,
            },
          ],
        },
      },
      'GET /api/leaderboard': {
        body: {
          tasks_total: 10,
          tasks_merged: 4,
          members: [
            {
              member: 'ada',
              total_score: 100,
              share_pct: 100,
              verified_leaves: 12,
              accepted_decompositions: 2,
              assisted_handoffs: 0,
              research_events: 0,
              active_minutes: 30,
              verify_calls: 15,
              research_self_reported_tokens: 0,
              self_reported_tokens: 2000,
              online: true,
            },
          ],
        },
      },
    });

    renderAt('/monitor?tab=models', <MonitorPage />);
    expect(await screen.findByRole('heading', { name: '模型分级指南' })).toBeInTheDocument();
    const lookupInput = screen.getByLabelText('按 model_id 试查分级');
    fireEvent.change(lookupInput, { target: { value: 'gemini-3-pro' } });
    expect(screen.getByText('gemini-3-pro')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '排行榜与动态' }));
    expect(await screen.findByRole('heading', { name: '模型贡献统计' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '只看在线' }));
    expect(screen.getByText('antigravity')).toBeInTheDocument();
  });

  it.each(['settled', 'pending'])('recovers from attribution markdown preview chunk failure with retry while keeping raw markdown accessible (%s preload)', async (preload) => {
    writeStoredToken('pm-test-planner');
    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: false,
          capabilities: ['tasks', 'planner'],
        },
      },
      'GET /api/health': {
        body: {
          ok: true,
          role: 'planner',
          roles: ['planner'],
          member_id: 'ada',
        },
      },
      'GET /api/tasks/T-recover/credits': {
        body: {
          task_id: 'T-recover',
          attribution_markdown: '## 恢复后标题\n\n- **ada**：3 个叶子',
          members: [],
        },
      },
    });

    const failure = new Error('Failed to fetch dynamically imported module');
    let rejectPreload!: (error: Error) => void;
    const flakyLoader = vi.fn<() => Promise<typeof MarkdownBody>>()
      .mockImplementationOnce(() => new Promise<never>((_, reject) => { rejectPreload = reject; }))
      .mockRejectedValue(failure);

    renderAt(
      '/workbench/T-recover',
      <VerificationsCreditsTab
        task={{
          task_id: 'T-recover',
          module_name: 'RecoverMod',
          status: 'ACTIVE',
          owner_planner: 'ada',
          priority: 50,
          dispatch_enabled: true,
          tags: [],
          nodes: [],
        }}
        loadMarkdownBody={flakyLoader}
      />,
    );

    expect(await screen.findByText(/## 恢复后标题/)).toBeVisible();
    expect(screen.getByRole('button', { name: '复制贡献鸣谢' })).toBeInTheDocument();

    // Opening preview shares an in-flight preload, but starts another load after a failed preload.
    await waitFor(() => expect(flakyLoader).toHaveBeenCalledTimes(1));
    if (preload === 'settled') await act(async () => { rejectPreload(failure); });
    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    if (preload === 'pending') {
      expect(screen.getByText('正在加载预览组件…')).toBeVisible();
      await act(async () => { rejectPreload(failure); });
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(/加载预览组件失败/);

    const firstPreviewLoads = preload === 'pending' ? 1 : 2;
    expect(flakyLoader).toHaveBeenCalledTimes(firstPreviewLoads);
    fireEvent.click(screen.getByRole('button', { name: '查看原始 Markdown' }));
    expect(screen.getByText(/## 恢复后标题/)).toBeVisible();

    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/加载预览组件失败/);
    expect(flakyLoader).toHaveBeenCalledTimes(firstPreviewLoads + 1);

    // Only the explicit retry gets a working chunk, irrespective of the preload timing.
    flakyLoader.mockResolvedValueOnce(MarkdownBody);
    fireEvent.click(screen.getByRole('button', { name: '重试加载预览' }));
    expect(flakyLoader).toHaveBeenCalledTimes(firstPreviewLoads + 2);
    expect(await screen.findByRole('heading', { name: '恢复后标题' })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
