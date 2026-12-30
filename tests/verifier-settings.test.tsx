import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider } from '../src/core/session';
import { AdminPage } from '../src/pages/AdminPage';
import { mockHost } from './helpers';
import host from './fixtures/verifier-host-4.7.json';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

// Both forms of Host-declared settings use data-setting-key. Other numeric
// controls and read-only capacity text are allowed, including on the worker tab.
function assertNoConcurrencyEditor(slotCell?: HTMLElement) {
  const telemetry = /max_concurrency|configured_slots|available_(?:trusted_|draft_)?slots/i;
  for (const card of document.querySelectorAll<HTMLElement>('[data-setting-key]')) {
    expect(card.dataset.settingKey).not.toMatch(telemetry);
  }
  const field = 'input:not([type="hidden"]), select, textarea, [role="spinbutton"], [role="slider"], [contenteditable="true"]';
  const writable = (el: Element) => !el.matches(':disabled, [readonly], [aria-readonly="true"], [aria-disabled="true"]');
  const label = /max_concurrency|configured_slots|(?:验证|节点|编译).*(?:并发|槽位)|最大并发|并发上限|配置槽位|有效上限/i;
  expect(screen.queryAllByLabelText(label, { selector: field }).filter(writable)).toHaveLength(0);
  for (const control of Array.from(document.querySelectorAll(field)).filter(writable)) {
    expect(control.getAttribute('name') ?? '').not.toMatch(telemetry);
  }
  const change = /(?:设置|调整|保存|修改|编辑|更改).*(?:并发|槽位|有效上限)/;
  expect(screen.queryAllByRole('button', { name: change }).filter(writable)).toHaveLength(0);

  if (slotCell) {
    expect(Array.from(slotCell.querySelectorAll(field)).filter(writable)).toHaveLength(0);
    expect(within(slotCell).queryAllByRole('button', { name: /编辑|修改|调整|保存/ }).filter(writable)).toHaveLength(0);
  }
}

// Redacted, trimmed GET samples from a local pm-host 4.7.0 with a fresh PG16 database.
// Worker data was replayed from PMEV stats-v1. The responses are not a live dispatch check.
// Only settings and overview.config.controls declare settings. Worker limits are telemetry.
it.each(['both', 'settings only', 'overview only', 'scoring metadata', 'no settings'])(
  'keeps verifier limits read-only when Host advertises no concurrency setting (%s)',
  async (source) => {
    const key = 'planner_can_create_tasks';
    const worker = host.verifiers.workers[0];
    const empty = source === 'no settings';
    expect(host.overview.live.workers[0]).toMatchObject({
      worker_id: worker.worker_id, max_concurrency: worker.max_concurrency,
    });
    expect(host.settings).not.toHaveProperty('max_concurrency');
    expect(host.overview.config.controls.map((control) => control.key)).not.toContain('max_concurrency');
    const unavailable = { status: 500, body: { error: 'unavailable' } };
    // Constructed extension from Host #1405 (50d07408), pm-router/src/routes/account.rs
    // attach_scoring_setting. These fields are not part of the captured 4.7.0 payload.
    const scoring = source === 'scoring metadata'
      ? { scoring_mode: 'legacy', scoring_mode_version: 0, points_service_configured: false }
      : {};
    const capabilities = source === 'scoring metadata' ? ['admin-control', 'verifiers'] : undefined;
    let setting = host.settings[key];
    const { calls } = mockHost({
      '/api/web/bootstrap': { body: { github_enabled: true, github_username: 'ada', github_bound: true, capabilities } },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' } },
      '/api/site-notices': { body: { notices: [] } },
      '/api/verifiers': { body: host.verifiers },
      '/api/admin/settings': source === 'overview only' ? unavailable : () => ({
        body: empty ? {} : { ...host.settings, [key]: setting, ...scoring },
      }),
      '/api/admin/overview': source === 'settings only' ? unavailable : () => ({
        body: {
          // Keep live.workers[].max_concurrency. Telemetry must not create a write control.
          ...host.overview,
          config: {
            ...host.overview.config,
            controls: empty ? [] : host.overview.config.controls.map((control) =>
              control.key === key ? { ...control, ...setting } : control),
          },
        },
      }),
      'POST /api/admin/settings': () => {
        // An explicit boolean overrides even a matching startup value. Only null resets it.
        const saved = { ...setting, value: true, overridden: true, version: 2 };
        // In one case simulate another admin resetting the override before the GET.
        // A v3 badge proves the UI consumed the readback instead of just the POST result.
        setting = source === 'settings only' ? { ...saved, overridden: false, version: 3 } : saved;
        return { body: saved };
      },
    });
    render(
      <MemoryRouter initialEntries={['/admin?tab=config']}>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <AdminPage />
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    const readsSince = (offset: number) =>
      calls.slice(offset).filter((call) => call.method === 'GET').map((call) => call.path);
    const checkSettingsReads = (offset: number) => waitFor(() => {
      expect(readsSince(offset)).toEqual(expect.arrayContaining(['/api/admin/settings', '/api/admin/overview']));
    });
    const writes = () => calls.filter((call) => call.method !== 'GET');
    if (empty) {
      // Even without any editable settings, overview still includes a worker limit.
      const panel = within(await screen.findByRole('region', { name: '运行时设置' }));
      await checkSettingsReads(0);
      expect(await panel.findByText('持久化生效')).toBeVisible();
      expect(await panel.findByText(/暂无可在线编辑的运行时设置/)).toBeVisible();
      assertNoConcurrencyEditor();
      expect(writes()).toHaveLength(0);
      return;
    }

    const findPanel = async () => {
      const panel = within(await screen.findByRole('region', { name: '运行时设置' }));
      await panel.findByText(source === 'settings only' ? /管理员概览读取失败/ : '持久化生效');
      await panel.findByText(source === 'overview only' ? /读取运行时设置失败/ : '允许 Planner 创建任务');
      return panel;
    };
    const plannerCard = (panel: ReturnType<typeof within>) => within(panel.getByText(key).closest('article')!);
    const panel = await findPanel();
    await checkSettingsReads(0);
    expect(await plannerCard(panel).findByText('当前：开启')).toBeVisible();
    assertNoConcurrencyEditor();

    const beforeRefresh = calls.length;
    setting = { ...setting, value: false, overridden: true, version: 1 };
    fireEvent.click(panel.getByRole('button', { name: '刷新设置' }));
    await checkSettingsReads(beforeRefresh);
    const planner = plannerCard(panel);
    expect(await planner.findByText('当前：关闭')).toBeVisible();
    assertNoConcurrencyEditor();
    expect(writes()).toHaveLength(0);

    fireEvent.click(planner.getByRole('switch'));
    expect(writes()).toHaveLength(0);
    fireEvent.click(planner.getByRole('button', { name: source === 'overview only' ? '应用' : '保存设置' }));
    // #313 reviews permission changes in a dialog. Earlier Web versions save directly.
    await waitFor(() => expect(screen.queryByRole('dialog') || writes().length).toBeTruthy());
    const dialog = screen.queryByRole('dialog');
    if (dialog) {
      expect(writes()).toHaveLength(0);
      expect(dialog).toHaveTextContent(key);
      expect(dialog).toHaveTextContent('当前值关闭');
      expect(dialog).toHaveTextContent('提交版本v1');
      expect(dialog).toHaveTextContent('目标值开启');
      fireEvent.click(within(dialog).getByRole('button', { name: '确认保存设置' }));
    }
    const expectedWrites = [
      { method: 'POST', path: '/api/admin/settings', body: { key, expected: 1, value: true } },
    ];
    await waitFor(() => expect(writes()).toEqual(expectedWrites));
    await checkSettingsReads(calls.findIndex((call) => call.method === 'POST') + 1);
    const savedCard = plannerCard(panel);
    expect(await savedCard.findByText('当前：开启')).toBeVisible();
    if (source !== 'overview only') expect(await savedCard.findByText(`v${setting.version}`)).toBeVisible();
    if (source === 'settings only') expect(savedCard.queryByText('已覆盖')).toBeNull();
    assertNoConcurrencyEditor();

    const beforeWorkers = calls.length;
    fireEvent.click(screen.getByRole('tab', { name: '验证节点' }));
    // The worker name may already be in overview. Queue counts come from /api/verifiers.
    expect(await screen.findByText(`正式排队 ${host.verifiers.queued_trusted_jobs}`)).toBeVisible();
    const workerRow = within(screen.getByText(worker.display_name).closest('tr')!);
    // Assert that the limits are displayed, not how each UI assesses dispatch eligibility.
    const limit = new RegExp(`^(?:运行 )?${worker.active_jobs} / (?:有效上限 )?${worker.max_concurrency}$`);
    expect(workerRow.getByText(worker.worker_id)).toBeVisible();
    const limitText = workerRow.getByText(limit);
    expect(limitText).toBeVisible();
    const breakdown = workerRow.getByText(/^正式.* · 草稿/);
    expect(breakdown).toHaveTextContent(new RegExp(`^正式[^·]* ${worker.available_trusted_slots}\\b`));
    expect(breakdown).toHaveTextContent(new RegExp(` · 草稿[^·]* ${worker.available_draft_slots}\\b`));
    expect(readsSince(beforeWorkers)).toContain('/api/verifiers');
    assertNoConcurrencyEditor(limitText.closest('td')!);
    expect(writes()).toEqual(expectedWrites);

    const beforeReturn = calls.length;
    fireEvent.click(screen.getByRole('tab', { name: '公告与设置' }));
    const reopened = await findPanel();
    expect(readsSince(beforeReturn)).toContain('/api/admin/settings');
    expect(await plannerCard(reopened).findByText('当前：开启')).toBeVisible();
    if (source !== 'overview only') {
      expect(await plannerCard(reopened).findByText(`v${setting.version}`)).toBeVisible();
    }
    assertNoConcurrencyEditor();
    expect(writes()).toEqual(expectedWrites);
  },
);
