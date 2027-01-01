import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteHeader } from '../src/components/SiteHeader';
import { readStoredToken, SessionProvider } from '../src/core/session';
import { mockHost } from './helpers';

const identity = { ok: true, member_id: 'alice', roles: ['prover'] };

function renderHeader(prefetch = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/monitor']}>
      <SessionProvider>
        <SiteHeader noticeCount={102} onPrefetchRoute={prefetch} />
        <button type="button">页外操作</button>
      </SessionProvider>
    </MemoryRouter>,
  );
}

function connect(value = ' test-only ') {
  fireEvent.click(screen.getByRole('button', { name: '令牌登录' }));
  fireEvent.change(screen.getByLabelText('成员令牌'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: '连接' }));
}

beforeEach(() => {
  localStorage.clear();
  window.__PROOFMESH_CONFIG__ = { bootstrap: { github_enabled: false } };
});

afterEach(() => {
  delete window.__PROOFMESH_CONFIG__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('header disclosures and token validation', () => {
  it('keeps the first click after asynchronous bootstrap and rejects an unconfirmed identity', async () => {
    delete window.__PROOFMESH_CONFIG__;
    mockHost({
      '/api/web/bootstrap': { body: { github_enabled: false } },
      '/api/health': { body: { ok: false, member_id: 'unverified', roles: [] } },
    });
    renderHeader();
    fireEvent.click(await screen.findByRole('button', { name: '令牌登录' }));
    const input = screen.getByLabelText('成员令牌');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'fake' } });
    fireEvent.click(screen.getByRole('button', { name: '连接' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法确认身份');
    expect(screen.queryByRole('link', { name: 'unverified' })).toBeNull();
    expect(screen.getByLabelText('成员令牌')).toHaveValue('');
  });

  it('handles IME, empty input, Escape, outside pointer and focus without keeping a draft', async () => {
    const { calls } = mockHost({});
    await act(async () => { renderHeader(); });
    const trigger = screen.getByRole('button', { name: '令牌登录' });
    connect('   ');
    const input = screen.getByLabelText('成员令牌');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAccessibleDescription('请输入成员令牌。');
    expect(input).toBeInvalid();
    expect(calls).toHaveLength(0);
    fireEvent.change(input, { target: { value: 'dismiss-me' } });
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(screen.getByLabelText('成员令牌')).toHaveValue('');
    const outside = screen.getByRole('button', { name: '页外操作' });
    fireEvent.pointerDown(outside);
    expect(screen.queryByLabelText('成员令牌')).toBeNull();
    fireEvent.click(trigger);
    act(() => outside.focus());
    expect(screen.queryByLabelText('成员令牌')).toBeNull();
    expect(outside).toHaveFocus();
    expect(readStoredToken()).toBe('');
  });

  it.each([true, false])('waits for health and only moves focus while the panel remains open (%s)', async (stay) => {
    const { fetchMock } = mockHost({});
    let resolve!: (reply: Response) => void;
    const response = new Promise<Response>((done) => { resolve = done; });
    fetchMock.mockReturnValueOnce(response);
    renderHeader();
    connect();
    expect(screen.getByRole('status')).toHaveTextContent('正在校验令牌');
    expect(screen.queryByText('令牌已连接')).toBeNull();
    expect(screen.queryByLabelText('成员令牌')).toBeNull();
    const outside = screen.getByRole('button', { name: '页外操作' });
    if (!stay) act(() => outside.focus());
    resolve(Response.json(identity));
    const link = await screen.findByRole('link', { name: 'alice' });
    expect(link).toHaveAttribute('href', '/account');
    expect(stay ? link : outside).toHaveFocus();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lets a user replace a rejected credential without reflecting the server error or the password', async () => {
    let rejected = true;
    const { calls } = mockHost({
      '/api/health': () => rejected
        ? { status: 401, body: { error: 'test-only' } }
        : { body: identity },
    });
    renderHeader();
    connect();
    expect(await screen.findByRole('alert')).toHaveTextContent('令牌无效或已过期');
    expect(screen.getByRole('banner')).not.toHaveTextContent('test-only');
    const input = screen.getByLabelText('成员令牌');
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    rejected = false;
    fireEvent.change(input, { target: { value: 'replacement' } });
    fireEvent.click(screen.getByRole('button', { name: '更换令牌' }));
    expect(await screen.findByRole('link', { name: 'alice' })).toHaveFocus();
    expect(calls.map(({ path }) => path)).toEqual(['/api/health', '/api/health']);
  });

  it('distinguishes a 403 from an outage, retries in place and permits local clearing', async () => {
    let status = 403;
    const { calls } = mockHost({ '/api/health': () => ({ status }) });
    renderHeader();
    connect();
    expect(await screen.findByRole('alert')).toHaveTextContent('无权访问');
    status = 503;
    fireEvent.click(screen.getByRole('button', { name: '重新校验令牌' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('暂时无法确认身份'));
    expect(readStoredToken()).toBe('test-only');
    fireEvent.change(screen.getByLabelText('成员令牌'), { target: { value: 'abandoned' } });
    fireEvent.click(screen.getByRole('button', { name: '清除本机令牌' }));
    expect(readStoredToken()).toBe('');
    expect(screen.getByRole('button', { name: '令牌登录' })).toBeInTheDocument();
    expect(screen.getByLabelText('成员令牌')).toHaveValue('');
    expect(calls).toHaveLength(2);
  });
});

describe('header navigation', () => {
  it('keeps help and repository links reachable and returns focus to the tools disclosure', async () => {
    mockHost({});
    await act(async () => { renderHeader(); });
    const toggle = screen.getByRole('button', { name: '更多工具' });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: 'ProofMesh GitHub 仓库' })).toHaveFocus();
    const guide = screen.getByRole('link', { name: '帮助：新手指南' });
    expect(guide).toHaveAttribute('href', '/welcome');
    fireEvent.keyDown(guide, { key: 'Escape' });
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: '令牌登录' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('成员令牌')).toHaveFocus();
  });

  it('moves focus and prefetches without activating links or overriding browser shortcuts', async () => {
    mockHost({});
    const prefetch = vi.fn();
    await act(async () => { renderHeader(prefetch); });
    const nav = within(screen.getByRole('navigation', { name: '主导航' }));
    const monitor = nav.getByRole('link', { name: '监控' });
    const workbench = nav.getByRole('link', { name: '工作台' });
    const docs = nav.getByRole('link', { name: '文档' });
    act(() => monitor.focus());
    fireEvent.keyDown(monitor, { key: 'ArrowRight' });
    expect(workbench).toHaveFocus();
    expect(prefetch).toHaveBeenLastCalledWith('/workbench');
    fireEvent.keyDown(workbench, { key: 'ArrowLeft', altKey: true });
    expect(workbench).toHaveFocus();
    fireEvent.keyDown(workbench, { key: 'End' });
    expect(docs).toHaveFocus();
    fireEvent.keyDown(docs, { key: 'Home' });
    expect(nav.getByRole('link', { name: '首页' })).toHaveFocus();
    expect(monitor).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: '公告，102 条未读' })).toHaveTextContent('99+');
  });

  it('moves only the pill between measurements without reading layout from animation frames', async () => {
    mockHost({});
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
      frames.set(++nextFrame, fn);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    await act(async () => { renderHeader(); });
    const nav = screen.getByRole('navigation', { name: '主导航' });
    const readWidth = vi.fn(() => 520);
    Object.defineProperties(nav, {
      clientWidth: { value: 520 },
      scrollWidth: { get: readWidth },
    });
    const monitor = within(nav).getByRole('link', { name: '监控' });
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 520, 44));
    vi.spyOn(monitor, 'getBoundingClientRect').mockReturnValue(new DOMRect(140, 0, 44, 44));
    fireEvent(window, new Event('resize'));
    const pill = nav.querySelector<HTMLElement>('.sliding-indicator')!;
    const first = pill.style.transform;
    const start = performance.now();
    const step = (offset: number) => {
      const pending = Array.from(frames.values());
      frames.clear();
      for (const fn of pending) fn(start + offset);
    };
    readWidth.mockClear();
    step(16);
    expect(pill.style.transform).not.toBe(first);
    for (let i = 2; i < 140 && frames.size; i++) step(16 * i);
    expect(readWidth).not.toHaveBeenCalled();
    expect(pill.style.transform).toBe('');
    expect(nav.style.getPropertyValue('--indicator-left')).toBe('140px');
    expect(frames.size).toBe(0);
  });

  it('reveals the current or focused link on resize and respects reduced motion on navigation', async () => {
    mockHost({});
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await act(async () => { renderHeader(); });
    const nav = screen.getByRole('navigation', { name: '主导航' });
    const scrollTo = vi.fn();
    Object.defineProperties(nav, {
      scrollTo: { value: scrollTo },
      clientWidth: { value: 120 },
      scrollWidth: { value: 340 },
    });
    const monitor = within(nav).getByRole('link', { name: '监控' });
    const join = within(nav).getByRole('link', { name: '接入' });
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 120, 44));
    vi.spyOn(monitor, 'getBoundingClientRect').mockReturnValue(new DOMRect(140, 0, 44, 44));
    vi.spyOn(join, 'getBoundingClientRect').mockReturnValue(new DOMRect(290, 0, 44, 44));
    fireEvent(window, new Event('resize'));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 102, behavior: 'auto' });
    act(() => join.focus());
    fireEvent(window, new Event('resize'));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 220, behavior: 'auto' });
    scrollTo.mockClear();
    fireEvent.click(join);
    expect(scrollTo).toHaveBeenCalledWith({ left: 220, behavior: 'auto' });
    expect(nav.style.getPropertyValue('--indicator-left')).toBe('290px');
  });
});
