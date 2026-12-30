import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commands, mcpToolResult, paths, reads, type Reader, type Writer } from '../src/api/endpoints';
import type { McpCallResponse } from '../src/api/types';
import { useSiteNotices } from '../src/core/notices';
import { canApproveProposals, healthRoles, SessionProvider, useSession } from '../src/core/session';
import { mockHost } from './helpers';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('paths', () => {
  it('builds query strings and encodes path segments', () => {
    expect(paths.modelTiers()).toBe('/api/models/tiers');
    expect(paths.modelTiers(' gpt-5 ')).toBe('/api/models/tiers?model_id=gpt-5');
    expect(paths.dispatchQueue()).toBe('/api/dispatch/queue?model_id=unknown');
    expect(paths.dispatchQueue({ model_id: 'm', ready_only: true })).toBe('/api/dispatch/queue?model_id=m&ready_only=true');
    expect(paths.taskNodeAction('L-a/b', 'n 1', 'guidance')).toBe('/api/tasks/L-a%2Fb/nodes/n%201/guidance');
    expect(paths.taskNodeAction('L-a/b', 'n 1', 'review-count-counterexample')).toBe(
      '/api/tasks/L-a%2Fb/nodes/n%201/review-count-counterexample',
    );
    expect(paths.adminGoldbachGap('L-abc', 'source')).toBe('/api/admin/goldbach/L-abc?submit_format=source');
    expect(paths.githubStart()).toBe('/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome');
    expect(paths.githubStart('/projects')).toBe('/auth/github/start?next=%2Fprojects');
    expect(paths.meTokens()).toBe('/api/me/tokens');
    expect(paths.meTokenRevoke('pat_a/b')).toBe('/api/me/tokens/pat_a%2Fb/revoke');
  });
});

describe('commands', () => {
  function recordingWriter() {
    const calls: Array<{ path: string; body: unknown }> = [];
    const writer: Writer = {
      post: async <T,>(path: string, body?: unknown) => {
        calls.push({ path, body });
        return {} as T;
      },
    };
    return { writer, calls };
  }

  it('sends an empty object body to read-only POST /auth/github/account', async () => {
    const { writer, calls } = recordingWriter();
    await commands.githubAccount(writer);
    expect(calls).toEqual([{ path: '/auth/github/account', body: {} }]);
  });

  it('wraps canonical MCP tool calls in JSON-RPC and only sends {enabled} for maintenance', async () => {
    const { writer, calls } = recordingWriter();
    await commands.callMcpTool(writer, 'submit_proof', { mode: 'draft', task_id: 'T' });
    await commands.setMaintenance(writer, true);
    expect(calls[0].path).toBe('/mcp');
    expect(calls[0].body).toMatchObject({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'submit_proof', arguments: { mode: 'draft', task_id: 'T' } },
    });
    expect(calls[1]).toEqual({ path: '/api/admin/maintenance', body: { enabled: true } });
  });

  it('sends PAT creation and single-token revoke commands to /api/me/tokens*', async () => {
    const { writer, calls } = recordingWriter();
    await commands.createMemberPat(writer, { label: 'cli', roles: ['prover'], expires_hours: 24 });
    await commands.revokeMemberPat(writer, 'pat_abc123');
    expect(calls).toEqual([
      { path: '/api/me/tokens', body: { label: 'cli', roles: ['prover'], expires_hours: 24 } },
      { path: '/api/me/tokens/pat_abc123/revoke', body: {} },
    ]);
  });

  it('unwraps MCP tool results and surfaces errors', () => {
    const ok: McpCallResponse = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"ok":true}' }] } };
    expect(mcpToolResult(ok)).toEqual({ ok: true });
    const text: McpCallResponse = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'plain' }] } };
    expect(mcpToolResult(text)).toBe('plain');
    const flagged: McpCallResponse = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'bad draft' }], isError: true } };
    expect(() => mcpToolResult(flagged)).toThrow('bad draft');
    const failed: McpCallResponse = { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'invalid params' } };
    expect(() => mcpToolResult(failed)).toThrow('invalid params');
  });
});

describe('task readers', () => {
  it('keeps uncached node notes separate from task history and its zero or nonzero cursor', async () => {
    const get = vi.fn().mockResolvedValue({ notes: [] });
    const reader: Reader = { get };
    const history = new AbortController();
    const node = new AbortController();

    await reads.taskNotes(reader, 'L-a/b', history.signal);
    await reads.taskNotes(reader, 'L-a/b', history.signal, 0);
    await reads.nodeNotes(reader, 'L-a/b', 'step A&B', node.signal);
    await reads.taskNotes(reader, 'L-a/b', history.signal, 137);

    expect(get.mock.calls).toEqual([
      ['/api/tasks/L-a%2Fb/notes?limit=50', { signal: history.signal }],
      ['/api/tasks/L-a%2Fb/notes?limit=50&since_id=0', { signal: history.signal }],
      ['/api/tasks/L-a%2Fb/notes?node_id=step+A%26B&limit=5', { signal: node.signal, noCache: true }],
      ['/api/tasks/L-a%2Fb/notes?limit=50&since_id=137', { signal: history.signal }],
    ]);
  });

  it('requests proofs for the full task detail while keeping summaries proof-free', async () => {
    const calls: Array<{ path: string; signal?: AbortSignal }> = [];
    const reader: Reader = {
      get: async <T,>(path: string, options?: { signal?: AbortSignal }) => {
        calls.push({ path, signal: options?.signal });
        return {} as T;
      },
    };
    const controller = new AbortController();

    await reads.task(reader, 'L-a/b ?中文', controller.signal);
    await reads.taskSummary(reader, 'L-a/b ?中文', controller.signal);

    expect(calls).toEqual([
      { path: '/api/tasks/L-a%2Fb%20%3F%E4%B8%AD%E6%96%87?include_proofs=1', signal: controller.signal },
      { path: '/api/tasks/L-a%2Fb%20%3F%E4%B8%AD%E6%96%87?include_proofs=0', signal: controller.signal },
    ]);
  });
});

describe('session roles', () => {
  it('derives roles and capabilities from /api/health for a member token', async () => {
    localStorage.clear();
    mockHost({
      'GET /api/web/bootstrap': { status: 404, body: {} },
      '/api/runtime': { body: { github_login: false, auth_required: false } },
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner', 'prover'], member_id: 'alice' } },
    });
    function Probe() {
      const session = useSession();
      return (
        <output>
          {[
            session.isAuthenticated ? 'auth' : 'anon',
            session.roles.join('+') || '-',
            session.memberId ?? '-',
            session.isPlanner ? 'planner' : 'no-planner',
            session.isAdmin ? 'admin' : 'no-admin',
            session.canOpenWorkbench ? 'workbench' : 'no-workbench',
          ].join(' ')}
          <button type="button" onClick={() => session.setToken('pm-test')}>
            connect
          </button>
        </output>
      );
    }
    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );
    expect(await screen.findByText(/anon - - no-planner no-admin workbench/)).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: 'connect' }).click());
    expect(await screen.findByText(/auth planner\+prover alice planner no-admin workbench/)).toBeInTheDocument();
  });

  it('refreshes the bootstrap in place without leaving the ready state', async () => {
    let calls = 0;
    mockHost({
      'GET /api/web/bootstrap': () => {
        calls += 1;
        return { body: { github_enabled: true, github_username: calls > 1 ? 'octocat' : null, github_bound: calls > 1 } };
      },
    });
    const wrapper = ({ children }: { children: ReactNode }) => <SessionProvider>{children}</SessionProvider>;
    const { result } = renderHook(() => useSession(), { wrapper });
    await waitFor(() => expect(result.current.bootstrapReady).toBe(true));
    expect(result.current.bootstrap.github_username).toBeNull();
    await act(async () => {
      await result.current.refreshBootstrap();
    });
    expect(result.current.bootstrapReady).toBe(true);
    expect(result.current.bootstrap.github_username).toBe('octocat');
  });

  it('exposes role helpers', () => {
    expect(healthRoles(null)).toEqual([]);
    expect(healthRoles({ role: 'admin', roles: [], member_id: 'a' })).toEqual(['admin']);
    expect(canApproveProposals({ role: 'planner', roles: ['planner'], member_id: 'p' })).toBe(false);
    expect(canApproveProposals({ role: 'planner', roles: ['planner'], member_id: 'p', planner_can_approve_replan: true })).toBe(true);
    expect(canApproveProposals({ role: 'planner', roles: ['planner'], member_id: 'p', allow_agent_approve_replan: true })).toBe(true);
    expect(canApproveProposals({ role: 'admin', roles: ['admin'], member_id: 'a' })).toBe(true);
  });
});

describe('useSiteNotices', () => {
  const wrapper = ({ children }: { children: ReactNode }) => <SessionProvider>{children}</SessionProvider>;

  it('returns non-empty notices', async () => {
    mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: false } },
      '/api/site-notices': { body: { notices: [{ id: 1, body: '维护通知', level: 'warning' }, { id: 2, body: '  ' }] } },
    });
    const { result } = renderHook(() => useSiteNotices(), { wrapper });
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toMatchObject({ id: 1, body: '维护通知' });
  });

  it('degrades to no notices when the feed fails', async () => {
    mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: false } },
      '/api/site-notices': { status: 500, body: { error: 'boom' } },
    });
    const { result } = renderHook(() => useSiteNotices(), { wrapper });
    await waitFor(() => expect(result.current).toEqual([]));
  });
});
