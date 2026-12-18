/* #725 E2: opt-in live verification against an isolated Host.
 *
 * Skipped unless `E2_LIVE_API_BASE` points at a disposable Host backed by an
 * isolated PostgreSQL schema (see docs/E2_JOINT_VERIFICATION.md). It renders
 * the real App with jsdom, talks to the real Host over HTTP (no fetch mock),
 * and records a sanitized request receipt (method + path + status only).
 *
 *   E2_LIVE_API_BASE=http://127.0.0.1:18787 \
 *   E2_LIVE_RECEIPT_FILE=receipts.json \
 *   npx vitest run tests/live-host.e2.test.tsx
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import App from '../src/App';
import { writeStoredToken } from '../src/core/session';

const base = process.env.E2_LIVE_API_BASE;
const receiptFile = process.env.E2_LIVE_RECEIPT_FILE;
const live = Boolean(base);
const describeLive = live ? describe : describe.skip;

type Receipt = { method: string; path: string; status: number };
const receipts: Receipt[] = [];
const realFetch = globalThis.fetch.bind(globalThis);

if (live) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await realFetch(input as RequestInfo, init);
    const url = new URL(String(input), base);
    receipts.push({
      method: (init?.method ?? 'GET').toUpperCase(),
      path: `${url.pathname}${url.search}`,
      status: response.status,
    });
    return response;
  }) as typeof fetch;
}

function applyConfig(token: string | null, path = '/projects/parity-725') {
  (window as unknown as { __PROOFMESH_CONFIG__?: unknown }).__PROOFMESH_CONFIG__ = {
    api_base: base,
  };
  localStorage.clear();
  sessionStorage.clear();
  if (token) writeStoredToken(token);
  window.history.pushState({}, '', path);
}

async function postJson(token: string, path: string, body: unknown) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  return { status: response.status, payload };
}

function submitDelivery(
  token: string,
  workId: number,
  context: string,
  purpose: string,
  eventIds: number[],
  instanceId: string,
) {
  return postJson(token, '/api/research/closeout/deliveries', {
    project_id: 'parity-725',
    task_id: 'L-e2',
    target_version: 2,
    direction: 'B',
    input_fingerprint: context,
    attempt_purpose: purpose,
    work_id: workId,
    instance_id: instanceId,
    epoch: 3,
    event_ids: eventIds,
  });
}

let adaPendingId = 0;
let boPendingId = 0;
let openNodeIds: string[] = [];
let leasedNodeIds: string[] = [];

describeLive('E2 live workbench against isolated Host', () => {
  beforeAll(async () => {
    const taskResponse = await fetch(`${base}/api/tasks/L-e2?include_proofs=0`, {
      headers: { Authorization: 'Bearer tok-ada-prover' },
    });
    expect(taskResponse.status).toBe(200);
    const taskDetail = (await taskResponse.json()) as {
      nodes: Array<{ node_id: string; status: string }>;
    };
    openNodeIds = taskDetail.nodes.filter((n) => n.status === 'OPEN').map((n) => n.node_id);
    leasedNodeIds = taskDetail.nodes
      .filter((n) => n.status === 'LEASED')
      .map((n) => n.node_id);
    expect(openNodeIds.length).toBeGreaterThan(0);
    expect(leasedNodeIds.length).toBeGreaterThan(0);

    const ada = await submitDelivery('tok-ada-prover', 105, 'ctx-105', 'new', [9, 10], 'ada:inst');
    expect(ada.status).toBe(200);
    adaPendingId = ada.payload.delivery.delivery_id;
    const bo = await submitDelivery('tok-bo-prover', 106, 'ctx-106', 'new', [11, 12], 'bo:inst');
    expect(bo.status).toBe(200);
    boPendingId = bo.payload.delivery.delivery_id;
  });

  afterEach(() => {
    cleanup();
  });

  afterAll(() => {
    if (receiptFile) {
      writeFileSync(
        receiptFile,
        JSON.stringify({ host: base, recorded_at: new Date().toISOString(), receipts }, null, 2),
      );
    }
  });

  it('member sees project workspace, open work, MCP claim guidance and own deliveries only', async () => {
    applyConfig('tok-ada-prover');
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'ProofMesh #725 · E2 隔离联调' }),
    ).toBeInTheDocument();
    expect(screen.getByText('当前身份 ada')).toBeInTheDocument();
    expect(await screen.findByText(/可领数：未知/)).toBeInTheDocument();
    // OPEN nodes are listed; the MCP-claimed (LEASED) node is not offered as open work.
    for (const open of openNodeIds) {
      expect(await screen.findByText(open)).toBeInTheDocument();
    }
    for (const leased of leasedNodeIds) {
      expect(screen.queryByText(leased)).toBeNull();
    }
    expect(screen.getByText(/claim_next_node/)).toBeInTheDocument();
    expect(screen.getByText(/claim_node/)).toBeInTheDocument();
    // No in-browser claim button: claiming goes through the MCP client.
    expect(screen.queryByRole('button', { name: /认领|领取/ })).not.toBeInTheDocument();

    // Member scoping: own deliveries are visible, another member's are not.
    const ownRow = (await screen.findByText(new RegExp(`交付 #${adaPendingId}\\b`))).closest('li');
    expect(ownRow).not.toBeNull();
    expect(within(ownRow as HTMLElement).getByRole('button', { name: '撤回' })).toBeInTheDocument();
    expect(within(ownRow as HTMLElement).queryByRole('button', { name: '通过' })).toBeNull();
    expect(screen.queryByText(new RegExp(`交付 #${boPendingId}\\b`))).toBeNull();
  });

  it('planner sees all deliveries, can request repair, then accept the resubmitted delivery', async () => {
    applyConfig('tok-plan-planner');
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: 'ProofMesh #725 · E2 隔离联调' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('当前身份 plan')).toBeInTheDocument();
    expect(screen.getAllByText('Planner').length).toBeGreaterThan(0);

    // Another member's pending delivery has review buttons.
    const boRow = (await screen.findByText(new RegExp(`交付 #${boPendingId}\\b`))).closest('li');
    expect(boRow).not.toBeNull();
    expect(within(boRow as HTMLElement).getByRole('button', { name: '通过' })).toBeInTheDocument();
    const repairButton = within(boRow as HTMLElement).getByRole('button', { name: '退修' });
    fireEvent.click(repairButton);
    await waitFor(() => {
      const row = screen
        .getByText(new RegExp(`交付 #${boPendingId}\\b`))
        .closest('li') as HTMLElement;
      expect(within(row).queryByRole('button', { name: '通过' })).toBeNull();
    });
    // A repaired delivery only allows dispute for non-authors.
    const repairedRow = screen
      .getByText(new RegExp(`交付 #${boPendingId}\\b`))
      .closest('li') as HTMLElement;
    expect(within(repairedRow).getByRole('button', { name: '争议' })).toBeInTheDocument();

    // Author resubmits a new attempt for the repair; planner sees it pending.
    const resubmitted = await submitDelivery(
      'tok-ada-prover',
      107,
      'ctx-107-repair',
      'repair',
      [13, 14],
      'ada:inst',
    );
    expect(resubmitted.status).toBe(200);
    const resubmittedId = resubmitted.payload.delivery.delivery_id as number;
    cleanup();
    applyConfig('tok-plan-planner');
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: 'ProofMesh #725 · E2 隔离联调' }),
    ).toBeInTheDocument();
    const freshRow = (
      await screen.findByText(new RegExp(`交付 #${resubmittedId}\\b`))
    ).closest('li');
    expect(freshRow).not.toBeNull();
    expect(within(freshRow as HTMLElement).getByText('待复核')).toBeInTheDocument();
    fireEvent.click(within(freshRow as HTMLElement).getByRole('button', { name: '通过' }));
    await waitFor(() => {
      const accepted = screen
        .getByText(new RegExp(`交付 #${resubmittedId}\\b`))
        .closest('li');
      expect(within(accepted as HTMLElement).getByText('已通过')).toBeInTheDocument();
    });
  });

  it('renders the guest gate and verifier-only restriction without leaking workspace data', async () => {
    applyConfig(null);
    render(<App />);
    expect(await screen.findByText('登录后进入证明工作台')).toBeInTheDocument();
    cleanup();

    applyConfig('tok-vera-verifier');
    render(<App />);
    expect(await screen.findByText('当前身份无权访问证明工作台')).toBeInTheDocument();
    expect(screen.queryByText(/可领数/)).toBeNull();
    expect(screen.queryByText('ProofMesh #725 · E2 隔离联调')).toBeNull();
  });
});
