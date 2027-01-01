import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { ConfigTab } from '../src/features/admin/ConfigTab';
import { VerifiersTab } from '../src/features/admin/VerifiersTab';
import type { AdminOverview } from '../src/api/types';
import { mockHost } from './helpers';

function renderAdminNode(element: React.ReactNode) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <SessionProvider>
            <ToastProvider>
              <ConfirmProvider>
                <Routes>
                  <Route path="/admin" element={element} />
                </Routes>
              </ConfirmProvider>
            </ToastProvider>
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: ['/admin'] },
  );
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('admin memoized tables across wall-clock deadline boundaries', () => {
  it('updates VerifiersTab cooling summary count and row badge together when cooldown_until passes without new data', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const baseMs = 1_750_000_000_000;
    vi.setSystemTime(baseMs);
    const cooldownSec = baseMs / 1000 + 10;

    writeStoredToken('pm-test-admin');
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, capabilities: ['admin-control', 'verifiers'] },
      },
      'GET /api/health': {
        body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' },
      },
      'GET /api/verifiers': {
        body: {
          verifier_mode: 'remote',
          online_workers: 1,
          total_workers: 1,
          jobs: { QUEUED: 0, CLAIMED: 0, DONE: 5, FAILED: 0 },
          workers: [
            {
              worker_id: 'w-cool-1',
              status: 'ONLINE',
              backend: 'lean4',
              active_jobs: 0,
              max_concurrency: 2,
              jobs_completed: 5,
              jobs_failed: 0,
              trusted: true,
              trusted_dispatch: false,
              cooldown_until: cooldownSec,
              cooldown_reason: 'TRANSIENT_FAULT',
            },
          ],
        },
      },
    });

    renderAdminNode(<VerifiersTab overview={null} onRefreshOverview={() => undefined} />);

    expect(await screen.findByText(/冷静期 1 个/)).toBeInTheDocument();
    expect(screen.getByText('冷静中')).toBeInTheDocument();

    // Flush passive effects before advancing fake timers past cooldown_until.
    await act(async () => {});
    act(() => {
      vi.advanceTimersByTime(11_000);
    });

    expect(screen.getByText(/冷静期 0 个/)).toBeInTheDocument();
    expect(screen.queryByText('冷静中')).toBeNull();
  });

  it('transitions ConfigTab notice status across starts_at and expires_at boundaries with unchanged notice props', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const baseMs = 1_750_000_000_000;
    vi.setSystemTime(baseMs);
    const startsSec = baseMs / 1000 + 10;
    const expiresSec = baseMs / 1000 + 25;

    writeStoredToken('pm-test-admin');
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, capabilities: ['admin-control', 'notices'] },
      },
      'GET /api/health': {
        body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' },
      },
      'GET /api/site-notices': {
        body: {
          notices: [
            {
              id: 42,
              body: '定时维护窗口通知',
              level: 'info',
              audience: 'human',
              public: true,
              starts_at: startsSec,
              expires_at: expiresSec,
            },
          ],
        },
      },
      'GET /api/admin/settings': {
        body: {},
      },
    });

    const fixedOverview = {
      config: {},
      live: {},
      broadcasts: {
        schedule: { mode: 'normal', generation: 1 },
        notices: [],
        leases: [],
      },
    } as unknown as AdminOverview;

    renderAdminNode(
      <ConfigTab
        overview={fixedOverview}
        overviewReady
        overviewError={null}
        onRefreshOverview={() => undefined}
      />,
    );

    const activeRegion = await screen.findByRole('region', { name: '现有公告列表' });
    expect(await within(activeRegion).findByText('待生效')).toBeInTheDocument();

    // Typing in the form before starts_at keeps status as 待生效.
    fireEvent.change(screen.getByPlaceholderText(/输入要向成员或智能体发布的公告内容/), {
      target: { value: '草稿输入中' },
    });
    expect(within(activeRegion).getByText('待生效')).toBeInTheDocument();

    // Crossing starts_at flips status to 生效中 without refetching.
    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    expect(within(activeRegion).getByText('生效中')).toBeInTheDocument();

    // Crossing expires_at moves notice to history as 已过期 and disables revoke.
    act(() => {
      vi.advanceTimersByTime(16_000);
    });
    expect(within(activeRegion).queryByText('生效中')).toBeNull();
    const historyRegion = screen.getByRole('region', { name: '历史公告列表' });
    expect(within(historyRegion).getByText('已过期')).toBeInTheDocument();
    expect(within(historyRegion).getByRole('button', { name: '撤销' })).toBeDisabled();
  });
});
