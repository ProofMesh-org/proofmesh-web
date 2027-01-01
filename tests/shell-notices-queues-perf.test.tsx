import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteNoticeBar } from '../src/components/ui/SiteNoticeBar';
import { SiteHeader } from '../src/components/SiteHeader';
import { anonymousNoticeReader, READ_NOTICES_STORAGE_KEY, DISMISSED_NOTICES_STORAGE_KEY } from '../src/core/noticeState';
import { noticeIsRead, readNoticeState, useNoticeState } from '../src/core/notices';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { MemberQueues } from '../src/features/research/MemberQueues';
import { mockHost } from './helpers';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__PROOFMESH_CONFIG__;
});

describe('Shell chrome, notice state O(1) lookup, and MemberQueues isolation', () => {
  it('evaluates noticeIsRead via WeakMap Set cache while keeping readNoticeState plain-object shape', () => {
    const scope = anonymousNoticeReader().key;
    localStorage.setItem(READ_NOTICES_STORAGE_KEY + ':' + scope, JSON.stringify(['id:10']));
    localStorage.setItem(DISMISSED_NOTICES_STORAGE_KEY + ':' + scope, JSON.stringify(['id:20']));
    const state = readNoticeState();
    expect(state).toEqual({ read: ['id:10'], dismissed: ['id:20'] });
    expect(noticeIsRead({ id: 10, body: 'a' }, state)).toBe(true);
    expect(noticeIsRead({ id: 20, body: 'b' }, state)).toBe(true);
    expect(noticeIsRead({ id: 30, body: 'c' }, state)).toBe(false);
  });

  it('keeps useNoticeState reference stable across parent re-renders and memoizes SiteHeader & SiteNoticeBar', async () => {
    const seenRefs: unknown[] = [];
    const notices = [{ id: 1, level: 'info', body: '系统维护完成' }];
    const onPrefetch = () => {};

    function Probe() {
      const [tick, setTick] = React.useState(0);
      const ns = useNoticeState();
      seenRefs.push(ns);
      return (
        <div>
          <button type="button" onClick={() => setTick((t) => t + 1)}>
            tick-{tick}
          </button>
          <SiteHeader noticeCount={1} onPrefetchRoute={onPrefetch} />
          <SiteNoticeBar notices={notices} />
        </div>
      );
    }

    const React = await import('react');
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: { github_enabled: true, github_username: null, github_bound: false, installer_origin: null },
    };
    mockHost({});
    render(
      <MemoryRouter initialEntries={['/']}>
        <SessionProvider>
          <Probe />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('系统维护完成')).toBeInTheDocument();
    const initialRef = seenRefs.at(-1);
    fireEvent.click(screen.getByRole('button', { name: 'tick-0' }));
    expect(screen.getByRole('button', { name: 'tick-1' })).toBeInTheDocument();
    expect(seenRefs.at(-1)).toBe(initialRef);
  });

  it('reloads MemberQueues on page 1 immediately when switching member tokens without retaining prior member items', async () => {
    writeStoredToken('tok-member-a');
    const isMemberB = (init?: RequestInit) =>
      new Headers(init?.headers).get('Authorization') === 'Bearer tok-member-b';

    mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': (init) => ({
        body: {
          ok: true,
          role: 'prover',
          roles: ['prover'],
          member_id: isMemberB(init) ? 'Bob' : 'Ada',
        },
      }),
      '/api/v4/projects/alpha/work?claimable=true&limit=4': (init) => ({
        body: isMemberB(init)
          ? { items: [], next_after: null }
          : {
              items: [
                {
                  project_id: 'alpha',
                  work_id: 'w-ada',
                  bench_id: 'parity-725',
                  manifest_version: '0.1.0',
                  kind: 'hypothesis_probe',
                  status: 'OPEN',
                  enabled: true,
                  claimable: true,
                  title: 'Ada 专属可认领工单',
                  work_version: 1,
                  lease_epoch: 0,
                  source_delivery_id: null,
                  source_version: null,
                  delivery_id: null,
                  verification_status: 'unverified',
                },
              ],
              next_after: null,
            },
      }),
      '/api/v4/projects/alpha/deliveries?pending=true&limit=4': {
        body: { items: [], next_after: null },
      },
    });

    function Switcher() {
      const { setToken } = useSession();
      return (
        <button type="button" onClick={() => setToken('tok-member-b')}>
          切到Bob
        </button>
      );
    }

    render(
      <MemoryRouter initialEntries={['/projects/alpha']}>
        <SessionProvider>
          <Switcher />
          <MemberQueues projectId="alpha" />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ada 专属可认领工单')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '切到Bob' }));
    expect(await screen.findByText('暂无可认领工作')).toBeInTheDocument();
    expect(screen.queryByText('Ada 专属可认领工单')).toBeNull();
  });

  it('reloads MemberQueues on page 1 when a cross-tab cookie switch changes memberId without bumping authEpoch', async () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: { github_enabled: true, github_username: 'ada', github_bound: true, installer_origin: null },
    };
    let activeCookieMember: 'Ada' | 'Cara' = 'Ada';
    const { calls } = mockHost({
      '/api/health': () => ({
        body: { ok: true, role: 'prover', roles: ['prover'], member_id: activeCookieMember },
      }),
      '/api/v4/projects/alpha/work?claimable=true&limit=4': () => ({
        body:
          activeCookieMember === 'Ada'
            ? {
                items: [
                  {
                    project_id: 'alpha',
                    work_id: 'w-cookie-ada',
                    bench_id: 'parity-725',
                    manifest_version: '0.1.0',
                    kind: 'hypothesis_probe',
                    status: 'OPEN',
                    enabled: true,
                    claimable: true,
                    title: 'Cookie Ada 工单',
                    work_version: 1,
                    lease_epoch: 0,
                    source_delivery_id: null,
                    source_version: null,
                    delivery_id: null,
                    verification_status: 'unverified',
                  },
                ],
                next_after: null,
              }
            : { items: [], next_after: null },
      }),
      '/api/v4/projects/alpha/deliveries?pending=true&limit=4': {
        body: { items: [], next_after: null },
      },
    });

    function HealthRefresher() {
      const { refreshHealth } = useSession();
      return (
        <button type="button" onClick={refreshHealth}>
          同步跨标签页会话
        </button>
      );
    }

    render(
      <MemoryRouter initialEntries={['/projects/alpha']}>
        <SessionProvider>
          <HealthRefresher />
          <MemberQueues projectId="alpha" />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Cookie Ada 工单')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/api/v4/projects/alpha/work?claimable=true&limit=4')).toHaveLength(1);

    activeCookieMember = 'Cara';
    fireEvent.click(screen.getByRole('button', { name: '同步跨标签页会话' }));
    expect(await screen.findByText('暂无可认领工作')).toBeInTheDocument();
    expect(screen.queryByText('Cookie Ada 工单')).toBeNull();
  });
});
