import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ApiClient } from '../src/api/client';
import { AccountPointsPanel } from '../src/features/account/AccountPointsPanel';
import { mockHost } from './helpers';

afterEach(() => vi.unstubAllGlobals());

const known = { member: 'octo', total_score: 257, verified_leaves: 10,
  accepted_decompositions: 2, assisted_handoffs: 0, active_minutes: 0, self_reported_tokens: 0 };
const nodes = Array.from({length:20}, (_, n) => ({ task_id: 'A'+String(n+1).padStart(2, '0'), node_id: 'leaf' }));
function show(solved: {task_id:string; node_id:string; solved_at?:number}[]=nodes) {
  render(<MemoryRouter><AccountPointsPanel client={new ApiClient(() => '')} memberId="octo"
    credits={{ main_site:{ points:1280 } }} solved={solved} /></MemoryRouter>);
  return within(screen.getByRole('region', {name: '个人积分'}));
}

describe('review #317', () => {
  it('does not invent activity zeroes for a missing S1 member or copy counts from a historical summary', async () => {
    mockHost({
      '/api/leaderboard': { body: { historical_available: true, scoring_source: 'proofmesh-points', members: [] } },
      '/api/leaderboard?scope=historical&member=octo': {
        body: { member_summary: { member: 'octo', total_score: 4.09, verified_leaves: 10, rank: 3 } },
      },
    });
    const panel = show();
    expect(await panel.findByText('4.09')).toBeVisible();
    expect(panel.getByText('历史排名 #3 · 10 叶子')).toBeVisible();
    expect(panel.getByText(/尚未提供个人贡献分项/)).toBeVisible();
    expect(panel.queryByRole('list', { name: '贡献构成（次）' })).toBeNull();
    expect(within(panel.getByLabelText('积分来源')).getByText('0')).toBeVisible();
  });
  it('keeps a zero historical score from account credits without requesting a second board', async () => {
    const { calls } = mockHost({
      '/api/leaderboard': { body: { historical_available: true, scoring_source: 'proofmesh-points', members: [known] } },
    });
    render(<MemoryRouter><AccountPointsPanel client={new ApiClient(() => '')} memberId="octo"
      credits={{ internal: { score: 0 } }} /></MemoryRouter>);
    const history = await screen.findByText('历史累计贡献分');
    expect(history.parentElement).toHaveTextContent('历史累计贡献分0');
    expect(calls.map(({ path }) => path)).toEqual(['/api/leaderboard']);
  });
  it('honors explicit historical availability over obsolete embedded results', async () => {
    const { calls } = mockHost({
      '/api/leaderboard': { body: {
        historical_available: false, scoring_source: 'proofmesh-points', members: [known],
        historical_leaderboard: { members: [{ ...known, total_score: 920 }] },
      } },
    });
    const panel = show();
    await panel.findByText('257');
    expect(panel.queryByText('920')).toBeNull();
    expect(calls.map(({ path }) => path)).toEqual(['/api/leaderboard']);
  });
  it('keeps denied historical reads private until the member summary can be read again', async () => {
    let status = 403;
    mockHost({
      '/api/leaderboard': { body: { historical_available: true, scoring_source: 'proofmesh-points', members: [known] } },
      '/api/leaderboard?scope=historical&member=octo': () => status === 200
        ? { body: { member_summary: { member: 'octo', total_score: 0.03, rank: 4 } } }
        : { status },
    });
    const panel = show();
    await panel.findByText(/当前会话无法读取/);
    status = 500;
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(panel.queryByText('1,280')).toBeNull();
    status = 200;
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(await panel.findByText('0.03')).toBeVisible();
    expect(panel.getByText('257')).toBeVisible();
    expect(panel.getByText('1,280')).toBeVisible();
  });
  it('preserves hundredths in leaderboard totals and pool splits', async () => {
    mockHost({ '/api/leaderboard': { body: {
      scoring_source: 'proofmesh-points',
      members: [{ ...known, total_score: 0.04, solve_score: 0.01, compute_score: 0.03 }],
    } } });
    const panel = show();
    expect(await panel.findByText('0.04')).toBeInTheDocument();
    expect(panel.getByText('0.01 积分')).toBeInTheDocument();
    expect(panel.getByText('0.03 积分')).toBeInTheDocument();
  });
  it('keeps measured historical zeroes when a member has no S1 row', async () => {
    mockHost({ '/api/leaderboard': { body: {
      scoring_source: 'proofmesh-points', members: [],
      historical_leaderboard: { scoring_source: 'legacy', members: [{ ...known, total_score: 12.34 }] },
    } } });
    const panel = show();
    expect(await panel.findByText('12.34')).toBeInTheDocument();
    expect(panel.getByText(/当前 S1 新赛季暂无入账积分/)).toBeInTheDocument();
    expect(panel.getByText(/以下分项来自历史榜/)).toBeInTheDocument();
    expect(panel.getByText('协助交接')).toHaveTextContent('协助交接 0 次');
    expect(panel.queryByText(/尚未提供/)).not.toBeInTheDocument();
  });
  it('keeps S1 placeholder activity separate from measured historical activity', async () => {
    mockHost({ '/api/leaderboard': { body: {
      scoring_source: 'proofmesh-points', members: [{ ...known, total_score: 0.04 }],
      historical_leaderboard: { scoring_source: 'legacy', members: [{ ...known, assisted_handoffs: 12 }] },
    } } });
    const panel = show();
    expect(await panel.findByText('0.04')).toBeInTheDocument();
    expect(panel.getByText('257')).toBeInTheDocument();
    expect(panel.queryByText('协助交接')).not.toBeInTheDocument();
    expect(panel.getByText(/尚未提供/)).toBeInTheDocument();
  });
  it('does not label the first eight lexical IDs as the most recent', async () => {
    mockHost({'/api/leaderboard':{body:{ members:[known] }}});
    const panel = show();
    await panel.findByText('257');
    expect(panel.getByText('A08 / leaf')).toBeInTheDocument();
    expect(panel.queryByText('A09 / leaf')).not.toBeInTheDocument();
    expect(panel.queryByRole('heading', {name: '最近贡献'})).not.toBeInTheDocument();
  });
  it('keeps chronological labeling when actual dates are present', async () => {
    mockHost({'/api/leaderboard':{body:{ members:[known] }}});
    const panel = show(nodes.map((node, n) => ({...node, solved_at: 1700000000+n*1000})));
    await panel.findByText('257');
    expect(panel.getByRole('heading', {name:'最近贡献'})).toBeInTheDocument();
    expect(panel.getByText('A20 / leaf')).toBeInTheDocument();
    expect(panel.queryByText('A01 / leaf')).not.toBeInTheDocument();
  });
  it('marks a mixed history as a sample and preserves its dated events', async () => {
    mockHost({'/api/leaderboard':{body:{ members:[known] }}});
    const panel = show([...nodes, { task_id:'Z', node_id:'new', solved_at:1700000000 }]);
    await panel.findByText('257');
    expect(panel.getByText('Z / new')).toBeInTheDocument();
    expect(panel.getByRole('heading', {name:'贡献记录（节选）'})).toBeInTheDocument();
  });
  it('does not report points-service placeholder zeroes as measured activity', async () => {
    mockHost({'/api/leaderboard':{body:{scoring_source:'proofmesh-points', members:[{...known,solve_score:210,compute_score:47}]}}});
    const panel=show();
    await panel.findByText('257');
    expect(panel.getByText('47 积分')).toBeInTheDocument();
    expect(panel.queryByText('活跃 0 分钟 · 自报 Token 0')).not.toBeInTheDocument();
    expect(panel.getByText(/尚未提供/)).toBeInTheDocument();
  });
  it('hides placeholder handoff counts even without the optional pool scores', async () => {
    mockHost({ '/api/leaderboard': { body: { scoring_source: 'proofmesh-points', members: [known] } } });
    const panel = show();
    await panel.findByText('257');
    const counts = within(panel.getByRole('list', { name: '贡献构成（次）' }));
    expect(counts.getByText('10 次')).toBeInTheDocument();
    expect(counts.getByText('2 次')).toBeInTheDocument();
    expect(counts.queryByText('协助交接')).not.toBeInTheDocument();
    expect(panel.getByText(/尚未提供/)).toBeInTheDocument();
  });
  it('keeps a native handoff count of zero', async () => {
    mockHost({ '/api/leaderboard': { body: { members: [known] } } });
    const panel = show();
    await panel.findByText('257');
    const counts = within(panel.getByRole('list', { name: '贡献构成（次）' }));
    expect(counts.getByText('协助交接')).toHaveTextContent('协助交接 0 次');
    expect(panel.queryByText(/尚未提供/)).not.toBeInTheDocument();
  });
  it('keeps measured handoff points even when leaderboard activity is unavailable', async () => {
    mockHost({
      '/api/leaderboard': { body: { scoring_source: 'proofmesh-points', members: [known] } },
      '/api/me/points': { body: { member_id: 'octo', breakdown: { handoff: 5 } } },
    });
    render(<MemoryRouter><AccountPointsPanel client={new ApiClient(() => '')} memberId="octo"
      capabilities={['member_points']} /></MemoryRouter>);
    expect(await screen.findByText('协助交接')).toHaveTextContent('协助交接 5 积分');
  });
  it('does not reset Retry-After by remounting the same account panel', async () => {
    const {calls} = mockHost({'/api/leaderboard':{ status:429, headers:{'Retry-After':'120'} }});
    const client = new ApiClient(() => '');
    const panel = <MemoryRouter><AccountPointsPanel client={client} memberId="octo" /></MemoryRouter>;
    const first = render(panel);
    await screen.findByText(/请求过于频繁/);
    first.unmount();
    render(panel);
    await screen.findByText(/请求过于频繁/);
    expect(calls.filter(call => call.path === '/api/leaderboard')).toHaveLength(1);
    try {
      vi.setSystemTime(Date.now() + 121_000);
      await act(async () => { fireEvent(document, new Event('visibilitychange')); });
      expect(calls.filter(call => call.path === '/api/leaderboard')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('isolates optional read denials from account data during recovery', async () => {
    let status = 200;
    mockHost({'/api/leaderboard': () => status === 200 ?
      {body: {members:[known]}} : {status, headers:{'Retry-After':'90'}}});
    const panel = show();
    await panel.findByText('257');
    status = 403;
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(panel.getByText(/当前会话无法读取/)).toBeInTheDocument();
    status = 429;
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(panel.getByText(/请求过于频繁/)).toBeInTheDocument();
    expect(panel.queryByText('257')).not.toBeInTheDocument();
    expect(panel.queryByText('1,280')).not.toBeInTheDocument();
    expect(panel.queryByText('A01 / leaf')).not.toBeInTheDocument();
  });
  it('keeps a denied account hidden across remount and cooldown until reads succeed', async () => {
    let status = 403;
    const { calls } = mockHost({
      '/api/leaderboard': () => status === 200 ? { body: { members: [known] } }
        : { status, headers: { 'Retry-After': '90' } },
    });
    const client = new ApiClient(() => '');
    const panel = <MemoryRouter><AccountPointsPanel client={client} memberId="octo"
      credits={{ main_site: { points: 1280 } }} solved={nodes} /></MemoryRouter>;
    const first = render(panel);
    await screen.findByText(/当前会话无法读取/);
    status = 429;
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    await screen.findByText(/请求过于频繁/);
    first.unmount();

    render(panel);
    expect(screen.queryByText('1,280')).not.toBeInTheDocument();
    expect(screen.queryByText('A01 / leaf')).not.toBeInTheDocument();
    await screen.findByText(/请求过于频繁/);
    expect(screen.queryByText('1,280')).not.toBeInTheDocument();
    expect(screen.queryByText('A01 / leaf')).not.toBeInTheDocument();
    expect(calls).toHaveLength(2);
    try {
      vi.setSystemTime(Date.now() + 91_000);
      status = 500;
      await act(async () => { fireEvent(document, new Event('visibilitychange')); });
      expect(screen.queryByText('1,280')).not.toBeInTheDocument();
      expect(screen.queryByText('A01 / leaf')).not.toBeInTheDocument();
      status = 200;
      await act(async () => { fireEvent(document, new Event('visibilitychange')); });
      expect(screen.getByText('257')).toBeInTheDocument();
      expect(screen.getByText('1,280')).toBeInTheDocument();
      expect(screen.getByText('A01 / leaf')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
  it('requires a fresh detail read after a detail denial, scoped to client and member', async () => {
    let status = 401;
    mockHost({
      '/api/leaderboard': { body: { members: [known] } },
      '/api/me/points': () => status === 200 ? { body: { member_id: 'octo' } } : { status },
    });
    const client = new ApiClient(() => '');
    const panel = (api: ApiClient, member: string, details: boolean) =>
      <MemoryRouter><AccountPointsPanel client={api} memberId={member}
        capabilities={details ? ['member_points'] : []}
        credits={{ main_site: { points: 1280 } }} solved={nodes} /></MemoryRouter>;
    const first = render(panel(client, 'octo', true));
    await screen.findByText(/当前会话无法读取/);
    first.unmount();

    const otherMember = render(panel(client, 'second', false));
    expect(await screen.findByText('1,280')).toBeInTheDocument();
    otherMember.unmount();
    const otherClient = render(panel(new ApiClient(() => ''), 'octo', false));
    expect(await screen.findByText('257')).toBeInTheDocument();
    otherClient.unmount();

    const current = render(panel(client, 'octo', false));
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(screen.queryByText('1,280')).not.toBeInTheDocument();
    status = 500;
    current.rerender(panel(client, 'octo', true));
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(screen.queryByText('257')).not.toBeInTheDocument();
    expect(screen.queryByText('A01 / leaf')).not.toBeInTheDocument();
    status = 200;
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(screen.getByText('257')).toBeInTheDocument();
    expect(screen.getByText('A01 / leaf')).toBeInTheDocument();
  });
});
