import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RewardQuote } from '../src/api/types';
import { SessionProvider } from '../src/core/session';
import { PointsRewardsPanel, RewardQuoteBadge } from '../src/components/PointsRewards';
import { mockHost } from './helpers';

beforeEach(() => {
  localStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => vi.unstubAllGlobals());

function showRewards() {
  const quote: RewardQuote = {
    quoted_score: 21,
    reward_tier: 'HIGH_BOUNTY',
    quote_id: 'qt_1',
    locked_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 10_800_000).toISOString(),
  };
  return render(
    <SessionProvider>
      <PointsRewardsPanel />
      <RewardQuoteBadge quote={quote} />
      <RewardQuoteBadge quote={{ ...quote, quoted_score: 99, expires_at: '2025-01-01T00:00:00Z' }} />
    </SessionProvider>,
  );
}

it('shows authenticated display fields and ignores expired quotes', async () => {
  mockHost({
    '/api/web/bootstrap': { body: { github_enabled: false, scoring_mode: 'microservice' } },
    '/api/rewards/incentive-policy': {
      body: {
        headline: '🔥 动态悬赏已开启',
        lock_window_hours: 3,
        highlights: [{ badge: 'PRICE_LOCK_3H', title: '3 小时所见即所得锁价', summary: '查分即锁价' }],
        weights: [9000],
      },
    },
  });
  showRewards();
  expect(await screen.findByRole('heading', { name: '🔥 动态悬赏已开启' })).toBeInTheDocument();
  expect(screen.getByText('3 小时所见即所得锁价')).toBeInTheDocument();
  expect(screen.getByText(/HIGH_BOUNTY · \+21\.0 分 · 3h 锁价悬赏/)).toBeInTheDocument();
  expect(screen.queryByText(/99\.0|9000/)).not.toBeInTheDocument();
});

it('uses the runtime fallback for old bootstrap endpoints', async () => {
  mockHost({
    '/api/runtime': { body: { github_login: false, scoring_mode: 'microservice' } },
  });
  showRewards();
  expect(await screen.findByText('健康验证机每 30 分钟结算')).toBeInTheDocument();
});

it('keeps the legacy interface free of incentive policy requests and quote badges', async () => {
  const { calls } = mockHost({
    '/api/web/bootstrap': { body: { github_enabled: false, scoring_mode: 'legacy' } },
  });
  showRewards();
  await act(async () => {});
  expect(calls.some((call) => call.path === '/api/web/bootstrap')).toBe(true);
  expect(calls.some((call) => call.path === '/api/rewards/incentive-policy')).toBe(false);
  expect(screen.queryByRole('region', { name: '动态悬赏与奖励机制' })).not.toBeInTheDocument();
  expect(screen.queryByText(/锁价悬赏/)).not.toBeInTheDocument();
});

it('updates rewards when a tab revisits a Host switched elsewhere', async () => {
  let mode = 'legacy';
  const { calls } = mockHost({
    '/api/web/bootstrap': () => ({ body: { github_enabled: false, scoring_mode: mode } }),
  });
  showRewards();
  await act(async () => {});
  expect(calls.filter((call) => call.path === '/api/web/bootstrap')).toHaveLength(1);
  expect(screen.queryByRole('region', { name: '动态悬赏与奖励机制' })).not.toBeInTheDocument();
  mode = 'microservice';
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  expect(await screen.findByRole('region', { name: '动态悬赏与奖励机制' })).toBeInTheDocument();
  mode = 'legacy';
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await waitFor(() => expect(screen.queryByRole('region', { name: '动态悬赏与奖励机制' })).not.toBeInTheDocument());
});
