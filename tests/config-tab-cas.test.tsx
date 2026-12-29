import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminOverview } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider } from '../src/core/session';
import { ConfigTab } from '../src/features/admin/ConfigTab';
import { mockHost, type Route } from './helpers';

function makeOverview(controls: AdminOverview['config']['controls'] = []): AdminOverview {
  return {
    maintenance: { enabled: false, updated_at: 1 },
    config: {
      goldbach_focus: {
        value: { enabled: false, focus_limit: 1, mode: 'auto', task_ids: [] },
        startup: { enabled: false, focus_limit: 1, mode: 'auto', task_ids: [] },
        overridden: false,
      },
      controls,
      deployment: [],
    },
    broadcasts: [],
    live: { runtime: { server_time: 1 } },
    github: { requests: [] },
  } as unknown as AdminOverview;
}

function renderConfigTab(overview: AdminOverview = makeOverview(), onRefreshOverview = vi.fn()) {
  return render(
    <MemoryRouter initialEntries={['/admin?tab=config']}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <ConfigTab
              overview={overview}
              overviewReady
              overviewError={null}
              onRefreshOverview={onRefreshOverview}
            />
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

function baseRoutes(extra: Record<string, Route>): Record<string, Route> {
  return {
    '/api/web/bootstrap': {
      body: {
        github_enabled: true,
        github_username: 'ada',
        github_bound: true,
        installer_origin: null,
      },
    },
    '/api/health': {
      body: {
        ok: true,
        role: 'admin',
        roles: ['admin'],
        member_id: 'ada',
      },
    },
    '/api/site-notices': { body: { notices: [] } },
    ...extra,
  };
}

beforeEach(() => {
  localStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('hot-switches scoring with the server version and refreshes bootstrap after save', async () => {
  let mode = 'legacy';
  let version = 7;
  const { calls } = mockHost(baseRoutes({
    '/api/web/bootstrap': () => ({ body: { github_enabled: false, scoring_mode: mode } }),
    '/api/admin/settings': () => ({
      body: { scoring_mode: mode, scoring_mode_version: version, points_service_configured: true },
    }),
    'POST /api/admin/settings': (init) => {
      const payload = JSON.parse(String(init?.body));
      if (payload.expected !== version) return { status: 409 };
      mode = payload.value;
      version += 1;
      return { body: { value: mode, version, scoring_mode: mode, scoring_mode_version: version } };
    },
  }));
  renderConfigTab();
  const input = await screen.findByRole('combobox', { name: '计分引擎模式' });
  const card = within(input.closest('article')!);
  expect(input).toHaveValue('legacy');
  fireEvent.change(input, { target: { value: 'microservice' } });
  fireEvent.click(card.getByRole('button', { name: '保存设置' }));
  await card.findByText('v8');
  fireEvent.change(input, { target: { value: 'legacy' } });
  fireEvent.click(card.getByRole('button', { name: '保存设置' }));
  await card.findByText('v9');
  expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
    { key: 'scoring_mode', expected: 7, value: 'microservice' },
    { key: 'scoring_mode', expected: 8, value: 'legacy' },
  ]);
  expect(calls.filter((call) => call.path === '/api/web/bootstrap').length).toBeGreaterThan(1);
  expect(screen.queryByText(/数据格式异常/)).not.toBeInTheDocument();
});

it('shows the active mode and prevents selecting an unconfigured points service', async () => {
  mockHost(baseRoutes({
    '/api/admin/settings': { body: { scoring_mode: 'legacy', scoring_mode_version: 0, points_service_configured: false } },
  }));
  renderConfigTab();
  expect(await screen.findByRole('option', { name: 'Points 微服务动态激励' })).toBeDisabled();
  expect(screen.getByText('Host 尚未配置积分微服务。')).toBeInTheDocument();
});

describe('ConfigTab optimistic concurrency (CAS) & reset draft preservation', () => {
  it('freezes expected while dirty across background settings refresh and triggers 409 instead of silently overwriting', async () => {
    let serverSetting = { value: 10, startup: 5, overridden: true, version: 1 };

    const { calls } = mockHost(
      baseRoutes({
        '/api/admin/settings': () => ({ body: { lease_seconds: { ...serverSetting } } }),
        'POST /api/admin/settings': (init) => {
          const body = JSON.parse(String(init?.body)) as { key: string; expected: unknown; value: unknown };
          if (body.expected !== serverSetting.version) {
            return { status: 409, body: { error: 'setting version mismatch' } };
          }
          serverSetting = {
            value: Number(body.value),
            startup: 5,
            overridden: true,
            version: serverSetting.version + 1,
          };
          return { body: { ...serverSetting } };
        },
      }),
    );

    renderConfigTab();

    const card = (await screen.findAllByText('lease_seconds'))[0].closest('article')!;
    expect(within(card).getByText('v1')).toBeInTheDocument();

    const input = within(card).getByRole('spinbutton') as HTMLInputElement;
    expect(input.value).toBe('10');

    // Admin A edits the setting (dirty = true, draft = '20', frozen expected = 1).
    fireEvent.change(input, { target: { value: '20' } });
    expect(input.value).toBe('20');

    // Admin B updates the same setting on the server to version 2 (value = 15).
    serverSetting = { value: 15, startup: 5, overridden: true, version: 2 };

    // A background settings refresh runs (tab becomes visible -> GET /api/admin/settings).
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
    });

    // The card shows the refreshed server badge v2, while preserving Admin A's draft.
    expect(await within(card).findByText('v2')).toBeInTheDocument();
    expect(input.value).toBe('20');

    // Admin A submits: MUST send frozen expected = 1, NOT the refreshed server version 2.
    fireEvent.click(within(card).getByRole('button', { name: '保存设置' }));

    await waitFor(() => {
      const post = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/settings');
      expect(post?.body).toEqual({ key: 'lease_seconds', expected: 1, value: 20 });
    });

    // Host rejects with 409 and UI surfaces the conflict prompt while keeping Admin A's draft.
    expect(await within(card).findByText(/409 冲突/)).toBeInTheDocument();
    expect(input.value).toBe('20');

    // Admin A clicks "刷新重载": draft & expected update to server's v2 (15).
    fireEvent.click(within(card).getByRole('button', { name: '刷新重载' }));
    await waitFor(() => {
      expect(input.value).toBe('15');
    });

    // Admin A edits again and saves -> now sends expected = 2 and succeeds.
    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.click(within(card).getByRole('button', { name: '保存设置' }));

    await waitFor(() => {
      const retryPost = calls
        .filter((c) => c.method === 'POST' && c.path === '/api/admin/settings')
        .find((c) => (c.body as Record<string, unknown>).expected === 2);
      expect(retryPost?.body).toEqual({ key: 'lease_seconds', expected: 2, value: 25 });
    });
    expect(await within(card).findByText('v3')).toBeInTheDocument();
  });

  it('preserves dirty draft and frozen expected when VersionedSettingCardBody reset fails or conflicts, and clears dirty after success', async () => {
    let serverSetting = { value: 10, startup: 5, overridden: true, version: 1 };
    let failReset = true;

    const { calls } = mockHost(
      baseRoutes({
        '/api/admin/settings': () => ({ body: { lease_seconds: { ...serverSetting } } }),
        'POST /api/admin/settings': (init) => {
          const body = JSON.parse(String(init?.body)) as { key: string; expected: unknown; value: unknown };
          if (failReset) {
            return { status: 409, body: { error: 'setting changed concurrently' } };
          }
          if (body.expected !== serverSetting.version) {
            return { status: 409, body: { error: 'setting version mismatch' } };
          }
          serverSetting = {
            value: body.value === null ? serverSetting.startup : Number(body.value),
            startup: 5,
            overridden: body.value !== null,
            version: serverSetting.version + 1,
          };
          return { body: { ...serverSetting } };
        },
      }),
    );

    renderConfigTab();

    const card = (await screen.findAllByText('lease_seconds'))[0].closest('article')!;
    const input = within(card).getByRole('spinbutton') as HTMLInputElement;

    // Admin edits draft (dirty = true, expected frozen at 1).
    fireEvent.change(input, { target: { value: '42' } });
    expect(input.value).toBe('42');

    // Concurrent server update + background refresh arrives (version becomes 2, value 18).
    serverSetting = { value: 18, startup: 5, overridden: true, version: 2 };
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
    });
    expect(await within(card).findByText('v2')).toBeInTheDocument();
    expect(input.value).toBe('42');

    // Admin clicks "恢复启动值" while dirty: MUST send frozen expected = 1 and NOT lose draft on 409.
    fireEvent.click(within(card).getByRole('button', { name: '恢复启动值' }));

    await waitFor(() => {
      const post = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/settings');
      expect(post?.body).toEqual({ key: 'lease_seconds', expected: 1, value: null });
    });
    expect(await within(card).findByText(/409 冲突/)).toBeInTheDocument();
    expect(input.value).toBe('42');

    // Another background refresh while still conflicted/dirty must still keep Admin's draft '42'.
    serverSetting = { value: 19, startup: 5, overridden: true, version: 3 };
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
    });
    expect(await within(card).findByText('v3')).toBeInTheDocument();
    expect(input.value).toBe('42');

    // Reload syncs to v3 (19), then a successful reset clears dirty and updates to startup value 5 (v4).
    fireEvent.click(within(card).getByRole('button', { name: '刷新重载' }));
    await waitFor(() => {
      expect(input.value).toBe('19');
    });

    failReset = false;
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.click(within(card).getByRole('button', { name: '恢复启动值' }));

    await waitFor(() => {
      const successReset = calls
        .filter((c) => c.method === 'POST' && c.path === '/api/admin/settings')
        .find((c) => (c.body as Record<string, unknown>).expected === 3);
      expect(successReset?.body).toEqual({ key: 'lease_seconds', expected: 3, value: null });
    });
    await waitFor(() => {
      expect(input.value).toBe('5');
      expect(within(card).getByText('v4')).toBeInTheDocument();
    });
  });

  it('preserves dirty draft and frozen expected when ControlSettingCard reset fails', async () => {
    const control = {
      key: 'max_concurrency',
      label: '最大并发',
      help: '同时运行的验证任务数',
      value: 8,
      startup: 4,
      overridden: true,
      version: 1,
      integer: true,
    };

    const { calls } = mockHost(
      baseRoutes({
        // Return a snapshot shape so ConfigTab falls back to overview.config.controls (ControlSettingCard).
        '/api/admin/settings': { body: { controls: [control], deployment: [], version: null } },
        'POST /api/admin/settings': { status: 409, body: { error: 'control version conflict' } },
      }),
    );

    const { rerender } = renderConfigTab(makeOverview([control]));

    const card = (await screen.findByText('max_concurrency')).closest('article')!;
    const input = within(card).getByRole('spinbutton') as HTMLInputElement;
    expect(input.value).toBe('8');

    // Admin edits draft (dirty = true, expected frozen at 1).
    fireEvent.change(input, { target: { value: '12' } });
    expect(input.value).toBe('12');

    // Background overview refresh delivers updated control version 2 (value 6).
    const refreshedControl = { ...control, value: 6, version: 2 };
    rerender(
      <MemoryRouter initialEntries={['/admin?tab=config']}>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <ConfigTab
                overview={makeOverview([refreshedControl])}
                overviewReady
                overviewError={null}
                onRefreshOverview={vi.fn()}
              />
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
    expect(input.value).toBe('12');

    // Clicking "恢复启动值" must send frozen expected = 1 and preserve draft '12' after 409.
    fireEvent.click(within(card).getByRole('button', { name: '恢复启动值' }));

    await waitFor(() => {
      const post = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/settings');
      expect(post?.body).toEqual({ key: 'max_concurrency', expected: 1, value: null });
    });
    expect(await within(card).findByText(/409 冲突/)).toBeInTheDocument();
    expect(input.value).toBe('12');
  });

  it('advances expected immediately from the POST response so a rapid follow-up edit while onSaved() is pending sends v2 instead of stale v1', async () => {
    let serverSetting = { value: 10, startup: 5, overridden: true, version: 1 };
    let settingsGets = 0;
    let releaseSecondGet!: () => void;
    const secondGetGate = new Promise<void>((resolve) => {
      releaseSecondGet = resolve;
    });

    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = init?.method ?? 'GET';
      const path = `${url.pathname}${url.search}`;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, path, body });

      if (method === 'GET' && path === '/api/web/bootstrap') {
        return new Response(
          JSON.stringify({
            github_enabled: true,
            github_username: 'ada',
            github_bound: true,
            installer_origin: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'GET' && path === '/api/health') {
        return new Response(
          JSON.stringify({ ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'GET' && path === '/api/site-notices') {
        return new Response(JSON.stringify({ notices: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && path === '/api/admin/settings') {
        settingsGets += 1;
        if (settingsGets === 2) {
          await secondGetGate;
        }
        return new Response(JSON.stringify({ lease_seconds: { ...serverSetting } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST' && path === '/api/admin/settings') {
        if (body?.expected !== serverSetting.version) {
          return new Response(JSON.stringify({ error: 'setting version mismatch' }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        serverSetting = {
          value: body.value === null ? serverSetting.startup : Number(body.value),
          startup: 5,
          overridden: body.value !== null,
          version: serverSetting.version + 1,
        };
        return new Response(JSON.stringify({ ...serverSetting }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderConfigTab();

    const card = (await screen.findAllByText('lease_seconds'))[0].closest('article')!;
    const input = within(card).getByRole('spinbutton') as HTMLInputElement;
    expect(within(card).getByText('v1')).toBeInTheDocument();

    // First save: v1 -> v2 (POST returns version: 2, while follow-up GET #2 is still pending).
    fireEvent.change(input, { target: { value: '20' } });
    fireEvent.click(within(card).getByRole('button', { name: '保存设置' }));

    await waitFor(() => {
      expect(settingsGets).toBe(2);
      expect(input).not.toBeDisabled();
    });
    // The POST already confirmed v2. Keep the displayed value and the next CAS base in sync.
    expect(within(card).getByText('v2')).toBeVisible();
    expect(within(card).queryByText('v1')).toBeNull();
    expect(within(card).getByText('当前：20')).toBeVisible();
    expect(input.value).toBe('20');

    // Admin immediately edits to 25 (dirty = true) BEFORE GET #2 resolves.
    fireEvent.change(input, { target: { value: '25' } });
    expect(input.value).toBe('25');

    // Now GET #2 arrives with v2 while dirty = true (sync is blocked by dirty),
    // and admin submits 25 -> MUST send expected: 2 (not stale 1) and succeed.
    await act(async () => {
      releaseSecondGet();
    });
    expect(await within(card).findByText('v2')).toBeInTheDocument();
    expect(input.value).toBe('25');

    fireEvent.click(within(card).getByRole('button', { name: '保存设置' }));

    await waitFor(() => {
      const posts = calls.filter((c) => c.method === 'POST' && c.path === '/api/admin/settings');
      expect(posts).toHaveLength(2);
      expect(posts[0]?.body).toEqual({ key: 'lease_seconds', expected: 1, value: 20 });
      expect(posts[1]?.body).toEqual({ key: 'lease_seconds', expected: 2, value: 25 });
    });
    expect(within(card).queryByText(/409 冲突/)).not.toBeInTheDocument();
    expect(await within(card).findByText('v3')).toBeInTheDocument();
  });

  it('advances value-based expected immediately in ControlSettingCard on rapid follow-up edits before overview refreshes', async () => {
    let serverValue = 8;
    const control = {
      key: 'max_concurrency',
      label: '最大并发',
      help: '同时运行的验证任务数',
      value: 8,
      startup: 4,
      overridden: true,
      integer: true,
    };

    const { calls } = mockHost(
      baseRoutes({
        '/api/admin/settings': { body: { controls: [control], deployment: [], version: null } },
        'POST /api/admin/settings': (init) => {
          const body = JSON.parse(String(init?.body)) as { key: string; expected: unknown; value: unknown };
          if (body.expected !== serverValue) {
            return { status: 409, body: { error: 'control value mismatch' } };
          }
          serverValue = body.value === null ? control.startup : Number(body.value);
          return { body: { ok: true, key: control.key, value: serverValue } };
        },
      }),
    );

    // onRefreshOverview intentionally does NOT rerender new props yet (simulating slow/failed overview refetch).
    renderConfigTab(makeOverview([control]), vi.fn());

    const card = (await screen.findByText('max_concurrency')).closest('article')!;
    const input = within(card).getByRole('spinbutton') as HTMLInputElement;

    // Save 1: 8 -> 12
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.click(within(card).getByRole('button', { name: '应用' }));

    await waitFor(() => {
      const posts = calls.filter((c) => c.method === 'POST' && c.path === '/api/admin/settings');
      expect(posts).toHaveLength(1);
      expect(posts[0]?.body).toEqual({ key: 'max_concurrency', expected: 8, value: 12 });
      expect(input).not.toBeDisabled();
    });

    // Save 2 immediately before overview prop updates: MUST send expected: 12 (not stale 8).
    fireEvent.change(input, { target: { value: '16' } });
    fireEvent.click(within(card).getByRole('button', { name: '应用' }));

    await waitFor(() => {
      const posts = calls.filter((c) => c.method === 'POST' && c.path === '/api/admin/settings');
      expect(posts).toHaveLength(2);
      expect(posts[1]?.body).toEqual({ key: 'max_concurrency', expected: 12, value: 16 });
    });
    expect(within(card).queryByText(/409 冲突/)).not.toBeInTheDocument();
  });
});
