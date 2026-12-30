import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminOverview } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider } from '../src/core/session';
import { hasUnsavedDrafts } from '../src/core/chunkRecovery';
import type { LeaseQuota } from '../src/features/admin/leaseQuota';
import { ConfigTab } from '../src/features/admin/ConfigTab';
import { mockHost, type Reply, type Route } from './helpers';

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

const key = 'active_lease_quota';
const startup = { coefficient: 0, base: 4, cap: 20 };
const proposed = { ...startup, coefficient: 0.02 };
const setting = (value = startup, version = 0, overridden = version > 0) => ({ value, startup, version, overridden });

function renderSettings(get: Route, post: Route = { status: 500 }) {
  const { calls } = mockHost(baseRoutes({ '/api/admin/settings': get, 'POST /api/admin/settings': post }));
  const overview = makeOverview([{ key, label: '通用 JSON 编辑', help: '', json: true, ...setting() }]);
  overview.config.persistent = true;
  renderConfigTab(overview);
  return () => calls.filter((c) => c.path === '/api/admin/settings');
}

async function editor() {
  const card = within(await screen.findByRole('article', { name: '活跃租约配额' }));
  const input = (name: string) => card.getByRole('spinbutton', { name });
  const change = (name: string, value: string) => fireEvent.change(input(name), { target: { value } });
  const button = (name: string) => card.getByRole('button', { name });
  return { card, input, change, button, preview: card.getByLabelText('配额预览') };
}

describe('admin active lease quota card', () => {
  it.each([
    {},
    { [key]: { ...setting(), version: null } },
    { [key]: { ...setting(), value: { cap: 20 } } },
  ])(
    'does not render a generic or writable quota on older or malformed hosts (%j)', async (extra) => {
      renderSettings({ body: { ...extra, planner_can_create_tasks: { value: true, startup: true, overridden: false, version: 0 } } });
      expect(await screen.findByRole('switch')).toBeVisible();
      expect(screen.queryByText('活跃租约配额')).toBeNull();
      expect(screen.queryByText('通用 JSON 编辑')).toBeNull();
    },
  );

  it('previews, saves all three fields with one CAS, reads back and resets with the new version', async () => {
    let entry = setting();
    const requests = renderSettings(() => ({ body: { [key]: entry } }), (init) => {
      const { value } = JSON.parse(String(init?.body)) as { value: LeaseQuota | null };
      entry = setting(value ?? startup, entry.version + 1, value !== null);
      return { body: entry };
    });
    const { card, input, change, button, preview } = await editor();
    expect(screen.queryByText('通用 JSON 编辑')).toBeNull();
    expect(preview).toHaveTextContent(/最终可持有 4 个/);
    change('示例积分', '1000');
    expect(hasUnsavedDrafts()).toBe(false);
    change('积分系数', '0.02');
    expect(hasUnsavedDrafts()).toBe(true);
    expect(preview).toHaveTextContent(/封顶前 24 个.*封顶名额 20 个.*最终可持有 20 个/);
    change('封顶名额', '30');
    expect(preview).toHaveTextContent('最终可持有 24 个');
    change('示例积分', '100');
    expect(preview).toHaveTextContent('最终可持有 6 个');
    fireEvent.click(button('保存配额'));
    expect(await card.findByText(/已保存并回读（v1）/)).toBeVisible();
    expect(requests().map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    expect(requests()[1].body).toEqual({ key, expected: 0, value: { ...proposed, cap: 30 } });
    expect(hasUnsavedDrafts()).toBe(false);
    fireEvent.click(button('恢复启动值'));
    expect(await card.findByText(/已保存并回读（v2）/)).toBeVisible();
    expect(requests()[3].body).toEqual({ key, expected: 1, value: null });
    expect(input('积分系数')).toHaveValue(0);
    expect(input('封顶名额')).toHaveValue(20);
    expect(preview).toHaveTextContent('最终可持有 4 个');
  });

  it('rejects invalid counts, out-of-range or overprecise decimals without a write', async () => {
    const requests = renderSettings({ body: { [key]: setting() } });
    const { input, change, button } = await editor();
    for (const [label, invalid] of [
      ['积分系数', '-1'], ['积分系数', '0.0000001'], ['基础名额', '0'],
      ['基础名额', '1.5'], ['封顶名额', ''], ['封顶名额', '1000001'], ['示例积分', '0.001'],
    ]) {
      const original = (input(label) as HTMLInputElement).value;
      change(label, invalid);
      expect(input(label)).toBeInvalid();
      expect(button('保存配额')).toBeDisabled();
      fireEvent.submit(button('保存配额').closest('form')!);
      change(label, original);
    }
    expect(requests()).toHaveLength(1);
  });

  it('preserves the draft across a 409 and a visibility refresh until explicit reapplication', async () => {
    let entry = setting();
    const requests = renderSettings(() => ({ body: { [key]: entry } }), (init) => {
      const { expected } = JSON.parse(String(init?.body));
      if (expected !== entry.version) return { status: 409 };
      entry = setting(proposed, expected + 1);
      return { body: entry };
    });
    const { card, change, input, button } = await editor();
    change('积分系数', '0.02');
    entry = setting({ ...startup, base: 6 }, 1);
    fireEvent.click(button('保存配额'));
    expect(await card.findByText(/409 冲突/)).toBeVisible();
    expect(await card.findByText('v1')).toBeVisible();
    entry = setting(startup, 2);
    fireEvent(document, new Event('visibilitychange'));
    expect(await card.findByText('v2')).toBeVisible();
    expect(input('积分系数')).toHaveValue(0.02);
    expect(button('保存配额')).toBeDisabled();
    fireEvent.click(button('重新应用草稿'));
    expect(requests().filter((c) => c.method === 'POST')).toHaveLength(1);
    fireEvent.click(button('保存配额'));
    expect(await card.findByText(/已保存并回读（v3）/)).toBeVisible();
    expect(requests().filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { key, expected: 0, value: proposed }, { key, expected: 2, value: proposed },
    ]);
  });

  it.each([
    ['保存配额失败', { status: 500 }, undefined],
    ['回读失败', { body: setting(proposed, 1) }, undefined],
    ['回读结果与保存请求不一致', { body: setting(proposed, 1) }, setting(startup, 1)],
    ['保存后配额又被更新', { body: setting(proposed, 1) }, setting(startup, 2)],
  ] as const)('keeps the draft until reload after %s', async (message, post, readback) => {
    let response: Reply = { body: { [key]: setting() } };
    const requests = renderSettings(() => response, () => {
      response = readback ? { body: { [key]: readback } } : { status: 500 };
      return post;
    });
    const { card, change, input, button } = await editor();
    change('积分系数', '0.02');
    fireEvent.click(button('保存配额'));
    expect(await card.findByText(new RegExp(message))).toBeVisible();
    expect(card.queryByText(/已保存并回读/)).toBeNull();
    if (message === '回读失败') {
      fireEvent.click(button('重新加载生效值'));
      expect(await card.findByText(/重新加载失败/)).toBeVisible();
    }
    expect(input('积分系数')).toHaveValue(0.02);
    expect(hasUnsavedDrafts()).toBe(true);
    response = { body: { [key]: setting(startup, 3) } };
    fireEvent.click(button('重新加载生效值'));
    await waitFor(() => expect(input('积分系数')).toHaveValue(0));
    expect(card.queryByRole('alert')).toBeNull();
    expect(hasUnsavedDrafts()).toBe(false);
    expect(requests().filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});

describe('quota permissions and readback under the Host settings contract', () => {
  it('hides the experimental card for a forbidden GET, even with an overview control', async () => {
    const requests = renderSettings({ status: 403, body: { error: 'forbidden' } });
    await screen.findByText(/读取运行时设置失败/);
    expect(screen.queryByRole('button', { name: '保存配额' })).toBeNull();
    expect(screen.queryByText('通用 JSON 编辑')).toBeNull();
    expect(requests().every(r => r.method === 'GET')).toBe(true);
  });

  it('blocks a repeat write on a denied save until fresh settings have been loaded', async () => {
    const requests = renderSettings({ body: { [key]: setting() } }, { status: 403 });
    const { change, button, card, input } = await editor();
    change('积分系数', '0.02');
    fireEvent.click(button('保存配额'));
    expect(await card.findByText(/保存配额失败/)).toBeVisible();
    expect(input('积分系数')).toHaveValue(0.02);
    expect(button('保存配额')).toBeDisabled();
    fireEvent.submit(button('保存配额').closest('form')!);
    expect(requests().filter(x => x.method === 'POST')).toHaveLength(1);
  });

  it('cannot discard a draft using a stale GET after a valid higher-version POST receipt', async () => {
    let observed = setting();
    const requests = renderSettings(() => ({ body: { [key]: observed } }), { body: setting(proposed, 1) });
    const { card, change, button, input } = await editor();
    change('积分系数', '0.02');
    fireEvent.click(button('保存配额'));
    await card.findByRole('alert');
    fireEvent.click(button('重新加载生效值'));
    await waitFor(() => expect(requests().filter(r => r.method === 'GET')).toHaveLength(3));
    await waitFor(() => expect(button('重新加载生效值')).not.toBeDisabled());
    expect(input('积分系数')).toHaveValue(0.02);
    expect(hasUnsavedDrafts()).toBe(true);
    expect(button('保存配额')).toBeDisabled();
    observed = setting(proposed, 1);
    fireEvent.click(button('重新加载生效值'));
    await card.findByText('v1');
    expect(hasUnsavedDrafts()).toBe(false);
    expect(requests().filter(x => x.method === 'POST')).toHaveLength(1);
  });

  it('does not permit another stale CAS if the 409 refresh returns the same version', async () => {
    const requests = renderSettings({ body: { [key]: setting() } }, { status: 409 });
    const { change, button, card } = await editor();
    change('基础名额', '6');
    fireEvent.click(button('保存配额'));
    await card.findByText(/409 冲突/);
    await waitFor(() => expect(requests().filter(r => r.method === 'GET')).toHaveLength(2));
    expect(button('保存配额')).toBeDisabled();
    fireEvent.submit(button('保存配额').closest('form')!);
    expect(requests().filter(x => x.method === 'POST')).toHaveLength(1);
  });
});
