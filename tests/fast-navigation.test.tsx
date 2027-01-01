import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App, { resolveLegacyHash } from '../src/App';
import { routeChunk, canPrefetchCode } from '../src/core/routeChunk';
import { RecentTaskProvider, useRememberTask, useResumeTask } from '../src/features/workbench/recentTask';
import { SessionProvider, useSessionAccess, writeStoredToken } from '../src/core/session';
import { mockHost, sampleSnapshot } from './helpers';

const delayed = vi.hoisted(() => {
  let release!: () => void;
  const ready = new Promise<void>((done) => { release = done; });
  return { ready, release };
});

vi.mock('../src/pages/MonitorPage', async () => {
  await delayed.ready;
  return { MonitorView: ({ tasksQuery }: { tasksQuery: { data: unknown } }) =>
    <h1>{tasksQuery.data ? '已接入快照' : '读取中'}</h1> };
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('intent loading and route recovery', () => {
  it('starts the snapshot before the module arrives, but never from hover/focus alone', async () => {
    const { calls } = mockHost({
      '/api/web/bootstrap': { body: { github_enabled: true, github_device_pat: true, installer_origin: location.origin } },
      '/api/cluster/live?public=1&view=online': { body: sampleSnapshot() },
      '/api/cluster/live?public=1&omit=leaderboards': { body: sampleSnapshot() },
      '/api/site-notices': { body: { notices: [] } },
    });
    render(<App />);
    await screen.findByText('44');
    const monitor = document.querySelector<HTMLAnchorElement>('nav.site-nav a[href="/monitor"]')!;
    const count = () => calls.filter((c) => c.path.includes('omit=leaderboards')).length;
    fireEvent.focus(monitor);
    expect(count()).toBe(0);
    fireEvent.click(monitor);
    await waitFor(() => expect(count()).toBe(1));
    expect(screen.getByText('正在加载页面…')).toBeVisible();
    await act(async () => { delayed.release(); });
    await screen.findByText('已接入快照');
    expect(count()).toBe(1);
  });

  it('retries a failed speculative import and shares only the successful code', async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(({ name }: { name: string }) => <p>{name}</p>);
    const Page = routeChunk<{ name: string }>(load, () => <p>正在读取</p>);
    await expect(Page.preload()).rejects.toThrow('offline');
    const p = Page.preload();
    expect(p).toBe(Page.preload());
    await p;
    const { rerender } = render(<Page name="A" />);
    expect(screen.getByText('A')).toBeVisible();
    rerender(<Page name="B" />);
    expect(screen.getByText('B')).toBeVisible();
    expect(screen.queryByText('A')).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('suppresses speculation offline, on slow networks and with data saver', () => {
    for (const connection of [{ saveData: true }, { effectiveType: 'slow-2g' }, { effectiveType: '2g' }]) {
      vi.stubGlobal('navigator', { onLine: true, connection });
      expect(canPrefetchCode()).toBe(false);
    }
    vi.stubGlobal('navigator', { onLine: false });
    expect(canPrefetchCode()).toBe(false);
    vi.stubGlobal('navigator', { onLine: true });
    expect(canPrefetchCode()).toBe(true);
  });

  it('preserves scope and explicit targets across old links without copying unrelated parameters', () => {
    expect(resolveLegacyHash('#workbench/T%2525?node=x%2Fy&tab=notes', '?token=bad&tab=tree'))
      .toBe('/workbench/T%2525?tab=notes&node=x%2Fy');
    expect(resolveLegacyHash('#workbench/Z?node=&tab=draft', '?q=ignore'))
      .toBe('/workbench/Z?tab=draft&node=');
    expect(resolveLegacyHash('#workbench?leased=1&page=3&next=ignored', '?q=ignore'))
      .toBe('/workbench?leased=1&page=3');
    expect(resolveLegacyHash('#live?tab=models&queue_ready=1&key=bad', ''))
      .toBe('/monitor?tab=models&queue_ready=1');
    expect(resolveLegacyHash('#live?tab=bad', '?code=private')).toBe('/monitor');
  });
});

function RecordVisit({ id }: { id: string }) {
  const { memberId } = useSessionAccess();
  useRememberTask(memberId ? id : undefined);
  return <button disabled={!memberId}>已读</button>;
}
function Home() {
  const target = useResumeTask();
  return <span>{target ?? '目录'}</span>;
}
function Demo() {
  const [home, setHome] = useState(false);
  return <RecentTaskProvider>
    <button onClick={() => setHome(!home)}>切换视图</button>
    {home ? <Home /> : <RecordVisit id="T-123" />}
  </RecentTaskProvider>;
}

describe('recent work', () => {
  it('rechecks the last successfully visited task, never persists it and hides a revoked target', async () => {
    writeStoredToken('dev-test');
    let denied = false;
    const { calls } = mockHost({
      '/api/web/bootstrap': { body: { github_enabled: false, task_tree_pages: true } },
      '/api/health': { body: { ok: true, roles: ['prover'], member_id: 'member' } },
      '/api/tasks/T-123/tree': () => denied ? { status: 403, body: {} }
        : { body: { task_id: 'T-123', root: { node_id: 'T' }, counts: { ALL: 1 }, status: 'ACTIVE' } },
    });
    render(<SessionProvider><Demo /></SessionProvider>);
    await waitFor(() => expect(screen.getByText('已读')).toBeEnabled());
    const toggle = screen.getByText('切换视图');
    fireEvent.click(toggle);
    await screen.findByText('/workbench/T-123');
    expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain('T-123');
    denied = true;
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await waitFor(() => expect(calls.filter(({ path }) => path.endsWith('/tree'))).toHaveLength(2));
    expect(screen.queryByText('/workbench/T-123')).toBeNull();
    expect(screen.getByText('目录')).toBeVisible();
    expect(calls.some((c) => c.path.includes('include_proofs'))).toBe(false);
  });
});
