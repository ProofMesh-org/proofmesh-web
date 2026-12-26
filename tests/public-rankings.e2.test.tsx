import { fork } from 'node:child_process';
import { once } from 'node:events';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import App from '../src/App';
import type { LiveLeaderboards } from '../src/api/live';

it('keeps the anonymous rankings response aggregate-only over HTTP', async () => {
  // Run the same read-only check against an isolated Engine when available.
  let base = process.env.E2_LIVE_API_BASE;
  const mock = base ? null : fork('mock/server.mjs', ['--port', '0'], {
    env: { ...process.env, MOCK_HOST: '127.0.0.1' },
    execArgv: [],
    silent: true,
  });
  const config = window as Window & { __PROOFMESH_CONFIG__?: unknown };
  const previous = config.__PROOFMESH_CONFIG__;
  const path = window.location.href;
  try {
    if (mock) {
      const [{ port }] = await once(mock, 'message', { signal: AbortSignal.timeout(5000) });
      base = 'http://127.0.0.1:' + port;
    }
    config.__PROOFMESH_CONFIG__ = { api_base: base };
    window.history.pushState({}, '', '/monitor?tab=leaderboard');
    const request = globalThis.fetch.bind(globalThis);
    const snapshots: Array<{ leaderboards: LiveLeaderboards & { verifiers: unknown[] } }> = [];
    const paths: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input), base);
      paths.push(url.pathname);
      const response = await request(input, init);
      if (url.pathname === '/api/cluster/live' && url.searchParams.get('public') === '1'
          && url.searchParams.get('omit') === 'tasks_summary' && response.status === 200) {
        snapshots.push(await response.clone().json());
      }
      return response;
    });
    render(<App />);
    await screen.findByText('当前 Host 要求登录后查看贡献者排行榜。');
    await waitFor(() => expect(snapshots.length).toBeGreaterThan(0));
    for (const { leaderboards } of snapshots) {
      expect(leaderboards?.members).toEqual([]);
      expect(leaderboards?.verifiers).toEqual([]);
      expect(leaderboards?.models).toBeInstanceOf(Array);
      expect(leaderboards?.harnesses).toBeInstanceOf(Array);
    }
    expect(paths).not.toContain('/api/leaderboard');
  } finally {
    cleanup();
    vi.restoreAllMocks();
    config.__PROOFMESH_CONFIG__ = previous;
    window.history.replaceState({}, '', path);
    mock?.kill();
  }
}, 15000);
