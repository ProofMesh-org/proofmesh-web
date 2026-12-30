import { gunzipSync } from 'node:zlib';
import { vi } from 'vitest';

export type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
export type Route = Reply | ((init: RequestInit | undefined) => Reply);

function decodeMockRequestBody(init?: RequestInit): string | undefined {
  if (init?.body === undefined || init?.body === null) return undefined;
  const encoding = new Headers(init.headers).get('Content-Encoding');
  if (encoding?.toLowerCase() === 'gzip' && (init.body instanceof Uint8Array || init.body instanceof ArrayBuffer)) {
    const view = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body);
    return gunzipSync(view).toString('utf8');
  }
  if (init.body instanceof Uint8Array) {
    return new TextDecoder().decode(init.body);
  }
  return String(init.body);
}

/** Installs a fetch stub that answers by "METHOD path" (or just path for GET). */
export function mockHost(routes: Record<string, Route>) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const path = `${url.pathname}${url.search}`;
    const rawBody = decodeMockRequestBody(init);
    calls.push({ method, path, body: rawBody ? JSON.parse(rawBody) : undefined });
    const route = routes[`${method} ${path}`] ?? (method === 'GET' ? routes[path] : undefined);
    const routeInit = init && rawBody !== undefined && typeof init.body !== 'string' ? { ...init, body: rawBody } : init;
    const reply = typeof route === 'function' ? route(routeInit) : route ?? { status: 404, body: { error: 'not found' } };
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...(reply.headers ?? {}) },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

/** A public snapshot that also carries the identifying fields the UI must never show. */
export function sampleSnapshot() {
  return {
    maintenance: false,
    online: {
      total_nodes: 44,
      window_seconds: 300,
      role_counts: { planner: 1, prover: 35, verifier: 8, researcher: 0 },
      planners: { count: 1, members: [{ member: 'secret-planner-alice' }] },
      provers: {
        count: 35,
        active_leased_nodes: 28,
        members: [{ member: 'secret-prover-bob', model_id: 'm', leased_nodes: 1 }],
      },
      verifiers: {
        busy_slots: 1,
        total_slots: 17,
        online_workers: 8,
        total_workers: 193,
        capacity: { L1: { workers: 6, free_slots: 13, queued: 0 }, L2: { workers: 0, free_slots: 0, queued: 0 } },
        queued: { count: 0, max_wait_ms: null },
        queue_wait_ms: { p50: 3, p95: 479.3, max: 137282 },
        queue_metrics: { by_member: { 'secret-queue-member': { samples: 1 } } },
      },
    },
    outcomes: {
      tasks_total: 368,
      tasks_active: 355,
      tasks_merged: 11,
      tasks_failed: 1,
      open_nodes: 121,
      leased_nodes: 28,
      needs_replan_nodes: 8,
      verified_leaves: 2251,
      accepted_decompositions: 1964,
      verified_lines: 861755,
      assisted_handoffs: 2068,
    },
    runtime: {
      version: '3.0.0',
      server_time: 1797010610,
      uptime_seconds: 22134,
      verify_runs_total: 26557,
      verify_runs_passed: 12952,
      verify_pass_rate_pct: 48.8,
      total_compile_seconds: 306862,
      total_active_minutes: 79527,
    },
    tokens: { self_reported_total: 259053267 },
    tasks_summary: [
      { task_id: 'L-a', status: 'ACTIVE', owner_planner: 'secret-owner-carol' },
      { task_id: 'L-b', status: 'ACTIVE' },
      { task_id: 'L-c', status: 'MERGED' },
    ],
    leaderboards: {
      members: [{ member: 'secret-leader-dave' }],
      verifiers: [{ worker_id: 'DESKTOP-SECRET-4569e074', member_id: 'secret-worker-erin', status: 'ONLINE' }],
    },
    recent_activity: {
      recent_verifications: [
        { run_id: 2, ok: true, tier: 'L1', duration_ms: 59836, node_id: 'secret-node-x', task_id: 'L-a' },
        { run_id: 1, ok: false, tier: 'DRAFT', duration_ms: 4659, node_id: 'secret-node-y', task_id: 'L-b' },
      ],
      recent_completions: [{ member_key: 'secret-completion-frank', node_id: 'n' }],
    },
    alerts: [
      { code: 'WORKER_OUTDATED', message: '验证节点可升级：DESKTOP-SECRET-4569e074', severity: 'info' },
      { code: 'NEEDS_REPLAN', message: '请 Planner 复查 8 个 NEEDS_REPLAN 节点', severity: 'warn' },
      { code: 'EXPIRING_LEASES', message: '请及时续租或交接：secret-lease-gina', severity: 'info' },
    ],
  };
}

export const SECRET_MARKERS = ['secret-', 'DESKTOP-SECRET'];
