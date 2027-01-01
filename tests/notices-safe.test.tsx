import { webcrypto } from 'node:crypto';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeNoticeQueue, noticeKey, noticePath, sanitizeLegacyNoticeLocation, SiteNoticesProvider,
  useNoticeState, useSiteNotices, useSiteNoticesQuery,
} from '../src/core/notices';
import { SessionProvider, useSession } from '../src/core/session';
import { NoticesPage } from '../src/pages/NoticesPage';
import { NoticePage } from '../src/pages/NoticePage';
import { mockHost } from './helpers';

function Header() {
  const notices = useSiteNotices();
  const state = useNoticeState();
  const { setToken, refreshHealth } = useSession();
  const query = useSiteNoticesQuery();
  return <>
    <output data-testid="count">{activeNoticeQueue(notices, state).length}</output>
    <button onClick={() => setToken('test-credential')}>登录</button>
    <button onClick={() => setToken('')}>退出</button>
    <button onClick={refreshHealth}>复核身份</button>
    <button onClick={query.refresh}>刷新公告</button>
  </>;
}

function mount(path = '/notices') {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <SiteNoticesProvider>
            <Header />
            <Routes>
              <Route path="/notices" element={<NoticesPage />} />
              <Route path="/notices/:noticeId" element={<NoticePage />} />
            </Routes>
          </SiteNoticesProvider>
        </SessionProvider>
      </MemoryRouter>
    </StrictMode>,
  );
}

const feed = '/api/site-notices';
const secret = '仅成员可见 / 维护计划? # 123';
const serialized = () => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]);
const unread = () => screen.getByTestId('count').textContent;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  window.__PROOFMESH_CONFIG__ = { bootstrap: { github_enabled: false } };
  window.history.replaceState(null, '', '/notices');
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('crypto', webcrypto);
});

afterEach(() => {
  delete window.__PROOFMESH_CONFIG__;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('notice links and authorization boundaries', () => {
  it('uses one request across the shell, list, detail and refresh, including StrictMode', async () => {
    const { calls } = mockHost({ [feed]: { body: { notices: [{ body: secret }] } } });
    const requests = () => calls.filter(call => call.path === feed).length;
    const view = mount();
    const link = await screen.findByRole('link', { name: /仅成员可见/ });
    const href = link.getAttribute('href')!;
    expect(href).toMatch(/^\/notices\/~[0-9a-f]{32}$/);
    expect(decodeURIComponent(href)).not.toContain(secret);
    expect(requests()).toBe(1);
    fireEvent.click(link);
    expect(await screen.findByText(/临时链接，无法分享/)).toBeVisible();
    expect(unread()).toBe('0');
    expect(requests()).toBe(1);
    expect(document.title).not.toContain(secret);
    expect(serialized()).not.toContain(secret);
    click('刷新公告');
    await waitFor(() => expect(requests()).toBe(2));
    expect(screen.getByText(secret)).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: '返回公告列表' }));
    expect(await screen.findByText('已读')).toBeVisible();
    expect(requests()).toBe(2);
    view.unmount();
    mount(href);
    expect(await screen.findByText(/临时链接已失效/)).toBeVisible();
    expect(screen.getByRole('link', { name: '返回公告列表' })).toHaveAttribute('href', '/notices');
    expect(unread()).toBe('1');
  });

  it('sanitizes an old body link before lookup and matches only the current visible feed', async () => {
    localStorage.setItem('proofmesh_read_notices_v1', JSON.stringify(['id:7', 'body:' + secret]));
    sessionStorage.setItem('proofmesh_dismissed_notices', JSON.stringify(['body:' + secret]));
    window.history.replaceState({ old: secret }, '', '/notices/body-' + encodeURIComponent(secret) + '?x=1#old');
    sanitizeLegacyNoticeLocation();
    expect(location.pathname).toMatch(/^\/notices\/~[0-9a-f]{32}$/);
    expect(location.search + location.hash).toBe('');
    expect(window.history.state).toBeNull();
    mockHost({ [feed]: { body: { notices: [{ body: secret }] } } });
    mount(location.pathname);
    expect(await screen.findByText(secret)).toBeVisible();
    expect(serialized()).not.toContain(secret);
    expect(JSON.parse(localStorage.getItem('proofmesh_read_notices_v1')!)).toEqual(['id:7']);
  });

  it('never echoes a malformed id, denied legacy body, or expired temporary handle', async () => {
    for (const id of ['', '..', 'body-' + secret, secret, '/outside', 'x'.repeat(500)]) {
      expect(noticePath({ id, body: secret })).toMatch(/^\/notices\/~[0-9a-f]{32}$/);
      expect(noticeKey({ id, body: secret })).not.toContain(secret);
    }
    expect(noticePath({ id: 'release-2.1', body: secret })).toBe('/notices/release-2.1');
    window.history.replaceState(null, '', '/notices/body-' + encodeURIComponent(secret));
    sanitizeLegacyNoticeLocation();
    mockHost({ [feed]: { body: { notices: [{ id: 7, body: '另一条' }] } } });
    mount(location.pathname);
    expect(await screen.findByText(/临时链接已失效/)).toBeVisible();
    expect(document.body.textContent + document.title + decodeURIComponent(location.href) + serialized()).not.toContain(secret);
    expect(unread()).toBe('1');
  });

  it('synchronizes only the current reader and refetches on member or role changes', async () => {
    let member = 'member-one';
    let role = 'admin';
    let reads = 0;
    mockHost({
      '/api/health': () => ({ body: { member_id: member, role, roles: [role] } }),
      [feed]: () => ({ body: { notices: [{ id: 7, body: '第' + (++reads) + '次' }] } }),
    });
    mount();
    expect(await screen.findByText('第1次')).toBeVisible();
    click('登录');
    expect(screen.queryByText('第1次')).toBeNull();
    fireEvent.click(await screen.findByText('第2次'));
    await waitFor(() => expect(unread()).toBe('0'));
    fireEvent.click(screen.getByRole('link', { name: '返回公告列表' }));
    const key = Object.keys(localStorage).find(name => name.startsWith('proofmesh_read_notices_v2:'))!;
    expect(key).toBeDefined();
    expect(key).not.toContain(member);
    expect(key).not.toContain('test-credential');
    localStorage.removeItem(key);
    fireEvent(window, new StorageEvent('storage', { key }));
    expect(unread()).toBe('1');
    localStorage.setItem(key, '["id:7"]');
    fireEvent(window, new StorageEvent('storage', { key }));
    expect(unread()).toBe('0');
    member = 'member-two';
    click('复核身份');
    expect(await screen.findByText('第3次')).toBeVisible();
    expect(unread()).toBe('1');
    expect(screen.queryByText('第2次')).toBeNull();
    role = 'prover';
    click('复核身份');
    expect(await screen.findByText('第4次')).toBeVisible();
    click('退出');
    expect(screen.queryByText('第4次')).toBeNull();
    expect(await screen.findByText('第5次')).toBeVisible();
    expect(unread()).toBe('1');
    expect(reads).toBe(5);
  });

  it('clears a previous body after refusal even if a retry also fails', async () => {
    let status = 200;
    mockHost({ [feed]: () => status === 200
      ? { body: { notices: [{ id: 43, body: secret }] } }
      : { status, body: { error: 'error-' + status } } });
    mount('/notices/43');
    expect(await screen.findByText(secret)).toBeVisible();
    for (status of [403, 503]) {
      click('刷新公告');
      expect(await screen.findByText(new RegExp('error-' + status))).toBeVisible();
      expect(screen.queryByText(secret)).toBeNull();
    }
  });

  it('drops a late member response on sign-out and hides explicitly private rows from guests', async () => {
    const { fetchMock } = mockHost({
      '/api/health': { body: { member_id: 'test-member', roles: ['prover'] } },
      [feed]: { body: { notices: [
        { id: 9, body: secret, public: false }, { id: 7, body: '公开消息', public: true },
      ] } },
    });
    const normal = fetchMock.getMockImplementation()!;
    let resolveMember: ((response: Response) => void) | undefined;
    let memberSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((input, init) => {
      if (String(input).endsWith(feed) && new Headers(init?.headers).has('authorization')) {
        memberSignal = init?.signal ?? undefined;
        return new Promise<Response>(resolve => { resolveMember = resolve; });
      }
      return normal(input, init);
    });
    mount();
    expect(await screen.findByText('公开消息')).toBeVisible();
    expect(screen.queryByText(secret)).toBeNull();
    click('登录');
    await waitFor(() => expect(resolveMember).toBeDefined());
    click('退出');
    expect(await screen.findByText('公开消息')).toBeVisible();
    expect(memberSignal?.aborted).toBe(true);
    await act(async () => {
      resolveMember!(Response.json({ notices: [{ id: 9, body: secret }] }));
    });
    expect(screen.queryByText(secret)).toBeNull();
    expect(unread()).toBe('1');
  });

  it('keeps a quota-limited reader’s dismissal in their own partition', async () => {
    let member = 'quota-first';
    mockHost({
      '/api/health': () => ({ body: { member_id: member, roles: ['prover'] } }),
      [feed]: { body: { notices: [{ id: 170, body: '配额测试' }] } },
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    mount();
    expect(await screen.findByText('配额测试')).toBeVisible();
    click('登录');
    fireEvent.click(await screen.findByText('配额测试'));
    await waitFor(() => expect(unread()).toBe('0'));
    fireEvent.click(screen.getByRole('link', { name: '返回公告列表' }));
    expect(await screen.findByText('已读')).toBeVisible();
    member = 'quota-second';
    click('复核身份');
    expect(await screen.findByText('未读')).toBeVisible();
    expect(unread()).toBe('1');
    expect(serialized()).not.toContain('配额测试');
  });

  it('polls once per minute and aborts an outstanding request only on shell teardown', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn((_path: string, init: RequestInit) => {
      signals.push(init.signal!);
      if (signals.length === 3) return new Promise<Response>(() => {});
      return Promise.resolve(Response.json({ notices: [{ id: 2, body: '窗口公告' }] }));
    }));
    const view = mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(signals).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(signals).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(signals).toHaveLength(3);
    fireEvent.click(screen.getByText('窗口公告'));
    expect(signals[2].aborted).toBe(false);
    view.unmount();
    expect(signals[2].aborted).toBe(true);
  });
});
