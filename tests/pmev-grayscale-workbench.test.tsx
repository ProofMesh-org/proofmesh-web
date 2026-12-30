import { gunzipSync } from 'node:zlib';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClient,
  ApiError,
  GZIP_REQUEST_THRESHOLD_BYTES,
  MAX_UNCOMPRESSED_JSON_BODY_BYTES,
  describeVerificationError,
  errorMessage,
} from '../src/api/client';
import { commands, paths, reads, type Reader, type Writer } from '../src/api/endpoints';
import type { CreateVerificationJobBody, TaskDetail } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import {
  DEFAULT_SINGLE_FILE_MAX_BYTES,
  MIB,
  PMEV_DEFINITIONS_BUDGET_MAX_BYTES,
  PMEV_MULTIFILE_SINGLE_MODULE_MAX_BYTES,
  PMEV_SINGLE_FILE_MAX_BYTES,
  PMEV_SUBMISSION_ID_RE,
  createVerificationSubmissionId,
  inferLeanModuleRole,
  normalizeLeanModuleName,
  utf8ByteLength,
  validateLeanModuleName,
} from '../src/features/workbench/pmevGrayscale';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Reply, type Route as MockRoute } from './helpers';

/** Mirrors `pm-host` `validate_paired_submission` (`[F-03A]`): rejects unpaired `(lease_epoch, submission_id)` with 400. */
function enforceHostPairedSubmission(body: CreateVerificationJobBody): Reply | null {
  const hasEpoch = body.lease_epoch !== undefined && body.lease_epoch !== null;
  const hasSubId = typeof body.submission_id === 'string' && body.submission_id.length > 0;
  if (hasEpoch !== hasSubId) {
    return { status: 400, body: { error: 'lease_epoch and submission_id must be provided together' } };
  }
  if (hasEpoch) {
    if (!Number.isInteger(body.lease_epoch) || (body.lease_epoch as number) < 1) {
      return { status: 400, body: { error: 'lease_epoch must be the positive integer returned by claim' } };
    }
    if (!PMEV_SUBMISSION_ID_RE.test(body.submission_id!)) {
      return {
        status: 400,
        body: { error: 'submission_id must be 1-96 ASCII letters, digits, dots, underscores, or hyphens' },
      };
    }
  }
  return null;
}

function renderWorkbench(initialEntry = '/workbench/L-gray-001?tab=draft&node=n-leased') {
  const router = createMemoryRouter(
    [
      {
        path: '/workbench/:taskId?',
        element: (
          <SessionProvider>
            <ToastProvider>
              <ConfirmProvider>
                <WorkbenchPage />
              </ConfirmProvider>
            </ToastProvider>
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: [initialEntry] },
  );
  return render(<RouterProvider router={router} />);
}

function makeGrayTask(leaseEpoch: number | null = 3): TaskDetail {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    task_id: 'L-gray-001',
    module_name: 'Conjectures.Goldbach.GrayBench',
    owner_planner: 'ada',
    status: 'ACTIVE',
    priority: 80,
    dispatch_enabled: true,
    tags: ['pmev', 'grayscale'],
    open_nodes: 0,
    leased_nodes: 1,
    verified_leaves: 0,
    total_leaves: 1,
    needs_replan_nodes: 0,
    paused_count: 0,
    server_time: nowSec,
    nodes: [
      {
        node_id: 'n-leased',
        parent_node_id: null,
        status: 'LEASED',
        statement: 'theorem GrayWork.Root.main : myConst + 0 = 42',
        version: 1,
        claimed_by: 'bob:prover-1',
        ...(leaseEpoch !== null ? { lease_epoch: leaseEpoch } : {}),
        draft_lease_matches: true,
        lease_expires_at: nowSec + 1800,
        depends_on: [],
      },
    ],
  };
}

function makeRoutes(
  extra: Record<string, MockRoute> = {},
  leaseEpoch: number | null = 3,
): Record<string, MockRoute> {
  const task = makeGrayTask(leaseEpoch);
  return {
    'GET /api/web/bootstrap': {
      body: {
        github_enabled: false,
        tokenless_workbench: false,
        remote_verifier: true,
        capabilities: ['mcp', 'planner', 'verifiers'],
      },
    },
    'GET /api/health': {
      body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' },
    },
    'GET /api/site-notices': { body: { notices: [] } },
    'GET /api/tasks': { body: [task] },
    'GET /api/tasks/L-gray-001?include_proofs=0': { body: task },
    'GET /api/tasks/L-gray-001/nodes/n-leased': {
      body: {
        task_id: 'L-gray-001',
        node_id: 'n-leased',
        version: 1,
        status: 'LEASED',
        statement: task.nodes[0].statement,
        depends_on: [],
        planner_guidance: '',
        pause_reason: '',
        pause_category: '',
        imports: [],
        verified_body: null,
        verified_helpers: null,
      },
    },
    ...extra,
  };
}

function makeLeanFile(content: string, filename: string, relativePath?: string): File {
  const file = new File([content], filename, { type: 'text/plain' });
  if (relativePath) {
    Object.defineProperty(file, 'webkitRelativePath', {
      value: relativePath,
      configurable: true,
    });
  }
  return file;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PMEV grayscale API seam, gzip transport & pure helpers', () => {
  it('exposes /api/verification-jobs endpoints and structured 429 / 400 error descriptions', async () => {
    expect(paths.verificationJobs()).toBe('/api/verification-jobs');
    expect(paths.verificationJob('vj_abcd/12')).toBe('/api/verification-jobs/vj_abcd%2F12');

    const postCalls: Array<{ path: string; body: unknown }> = [];
    const writer: Writer = {
      post: async <T,>(path: string, body?: unknown) => {
        postCalls.push({ path, body });
        return { job_id: 'vj_00000000000000000000000000000001', pending: true } as T;
      },
    };
    const subId = createVerificationSubmissionId('submit_proof', 3, 1);
    expect(subId).toMatch(PMEV_SUBMISSION_ID_RE);
    const payload: CreateVerificationJobBody = {
      operation: 'submit_proof',
      node_id: 'n-leased',
      lease_epoch: 3,
      submission_id: subId,
      verifier_channel: 'pmev',
      modules: [
        { module_name: 'GrayWork.Defs', role: 'definitions', code: 'def c : Nat := 1\n' },
        { module_name: 'GrayWork.Root', role: 'proof', is_root: true, code: 'theorem ok : c = 1 := rfl\n' },
      ],
    };
    await commands.createVerificationJob(writer, payload);
    expect(postCalls).toEqual([{ path: '/api/verification-jobs', body: payload }]);

    const getCalls: Array<{ path: string; noCache?: boolean }> = [];
    const reader: Reader = {
      get: async <T,>(path: string, options?: { noCache?: boolean }) => {
        getCalls.push({ path, noCache: options?.noCache });
        return { job_id: 'vj_00000000000000000000000000000001', pending: false } as T;
      },
    };
    await reads.verificationJob(reader, 'vj_00000000000000000000000000000001');
    expect(getCalls).toEqual([
      { path: '/api/verification-jobs/vj_00000000000000000000000000000001', noCache: true },
    ]);

    const inflightErr = new ApiError('PMEV_GRAYSCALE_INFLIGHT_LIMIT', {
      status: 429,
      path: '/api/verification-jobs',
      code: 'PMEV_GRAYSCALE_INFLIGHT_LIMIT',
      retryAfterSeconds: 15,
    });
    expect(describeVerificationError(inflightErr)).toMatchObject({
      code: 'PMEV_GRAYSCALE_INFLIGHT_LIMIT',
      status: 429,
      badge: '429 · PMEV_GRAYSCALE_INFLIGHT_LIMIT',
    });
    expect(errorMessage(inflightErr)).toContain('PMEV_GRAYSCALE_INFLIGHT_LIMIT');
    expect(errorMessage(inflightErr)).toContain('15 秒后');

    const budgetErr = new ApiError('definitions_budget_exceeded', {
      status: 400,
      path: '/api/verification-jobs',
      code: 'definitions_budget_exceeded',
      body: { error: 'definitions_budget_exceeded', detail: '2400000 > 2097152' },
    });
    expect(describeVerificationError(budgetErr)).toMatchObject({
      code: 'definitions_budget_exceeded',
      status: 400,
      badge: '400 · definitions_budget_exceeded',
      detail: '2400000 > 2097152',
    });
    expect(errorMessage(budgetErr)).toContain('definitions_budget_exceeded');
    expect(errorMessage(budgetErr)).toContain('2.0 MiB');

    // Also verify ApiClient parses 429 PMEV_GRAYSCALE_INFLIGHT_LIMIT from HTTP wire response
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: 'PMEV_GRAYSCALE_INFLIGHT_LIMIT', retry_after_seconds: 9 }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const api = new ApiClient(() => 'tok', undefined, () => '');
    const wireErr = await commands.createVerificationJob(api, payload).catch((err) => err);
    expect(wireErr).toBeInstanceOf(ApiError);
    expect(errorMessage(wireErr)).toContain('PMEV_GRAYSCALE_INFLIGHT_LIMIT');
    expect(errorMessage(wireErr)).toContain('9 秒后');
  });

  it('automatically gzip-compresses JSON requests > 64 KiB with Content-Encoding: gzip, falls back cleanly without CompressionStream, and rejects > 32 MiB with 413 ([F-03B])', async () => {
    const captured: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.push({
        url: String(input),
        headers: { ...((init?.headers as Record<string, string>) ?? {}) },
        body: init?.body,
      });
      return new Response(JSON.stringify({ job_id: 'vj_gzip0000000000000000000000000001', pending: true }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 'tok-gzip', undefined, () => '');

    // 1) Small JSON (<= 64 KiB) stays plain text without Content-Encoding
    const smallPayload: CreateVerificationJobBody = {
      operation: 'verify_draft',
      node_id: 'n-1',
      proof_body: 'by trivial',
    };
    await commands.createVerificationJob(api, smallPayload);
    expect(captured[0].headers['Content-Encoding']).toBeUndefined();
    expect(typeof captured[0].body).toBe('string');

    // 2) Large JSON (> 64 KiB) compresses via CompressionStream('gzip') and sets Content-Encoding: gzip
    const largeProof = `theorem big : True := trivial\n-- ${'z'.repeat(GZIP_REQUEST_THRESHOLD_BYTES + 8192)}`;
    const largePayload: CreateVerificationJobBody = {
      operation: 'submit_proof',
      node_id: 'n-1',
      lease_epoch: 2,
      submission_id: 'web_final_e2_test',
      verifier_channel: 'pmev',
      proof_body: largeProof,
    };
    await commands.createVerificationJob(api, largePayload);
    expect(captured[1].headers['Content-Type']).toBe('application/json');
    expect(captured[1].headers['Content-Encoding']).toBe('gzip');
    expect(captured[1].headers.Authorization).toBe('Bearer tok-gzip');
    expect(captured[1].body).toBeInstanceOf(Uint8Array);
    const compressedBytes = captured[1].body as Uint8Array;
    expect(compressedBytes.byteLength).toBeLessThan(GZIP_REQUEST_THRESHOLD_BYTES);
    const decompressedJson = JSON.parse(gunzipSync(compressedBytes).toString('utf8'));
    expect(decompressedJson).toEqual(largePayload);

    // 3) > 32 MiB uncompressed JSON throws client-side 413 ApiError without calling fetch
    const over32MiBPayload: CreateVerificationJobBody = {
      operation: 'submit_proof',
      node_id: 'n-1',
      verifier_channel: 'pmev',
      proof_body: 'x'.repeat(MAX_UNCOMPRESSED_JSON_BODY_BYTES + 1024),
    };
    const countBefore = fetchMock.mock.calls.length;
    const tooLargeErr = (await commands.createVerificationJob(api, over32MiBPayload).catch((e) => e)) as ApiError;
    expect(tooLargeErr).toBeInstanceOf(ApiError);
    expect(tooLargeErr.status).toBe(413);
    expect(tooLargeErr.message).toMatch(/32\.0 MiB/);
    expect(fetchMock.mock.calls.length).toBe(countBefore);

    // 4) Graceful fallback to plain JSON string when CompressionStream is unavailable
    vi.stubGlobal('CompressionStream', undefined);
    await commands.createVerificationJob(api, largePayload);
    const fallbackCall = captured[captured.length - 1];
    expect(fallbackCall.headers['Content-Encoding']).toBeUndefined();
    expect(typeof fallbackCall.body).toBe('string');
    expect(JSON.parse(fallbackCall.body as string)).toEqual(largePayload);
  });

  it('accurately measures UTF-8 bytes, normalizes module names, validates RESERVED_ROOTS / ASCII / Windows devices, and infers Lean module roles ([F-09])', () => {
    const sample = 'theorem α_β (n : ℕ) : True := trivial -- 中文 🧪';
    expect(utf8ByteLength(sample)).toBe(new TextEncoder().encode(sample).byteLength);

    expect(normalizeLeanModuleName('GrayWork/LemmaA.lean')).toBe('GrayWork.LemmaA');
    expect(normalizeLeanModuleName('./GrayWork\\Sub\\Root.lean')).toBe('GrayWork.Sub.Root');
    expect(normalizeLeanModuleName('Defs.lean')).toBe('Defs');

    // Valid module names
    expect(validateLeanModuleName('GrayWork.Root', 'GrayWork/Root.lean')).toBeNull();
    expect(validateLeanModuleName('GrayWork.Main', 'GrayWork/Main.lean')).toBeNull();
    expect(validateLeanModuleName('Defs', 'Defs.lean')).toBeNull();

    // Reserved top-level roots (`RESERVED_ROOTS` in pm-host `pmev_dag.rs`)
    for (const reserved of ['Main', 'PmSeal.Foo', 'PmAnchor.Goal', 'Init.Bar', 'Std.Data', 'Mathlib.Trick', 'ProofMesh.Fake', 'Lake.Build', 'Lib.Core', 'All.Everything']) {
      expect(validateLeanModuleName(reserved)).toMatch(/保留根命名空间前缀/);
    }

    // Windows reserved device names
    for (const winDev of ['Gray.CON', 'PRN.Sub', 'Gray.AUX', 'Gray.NUL', 'Gray.COM1', 'LPT9.Test']) {
      expect(validateLeanModuleName(winDev)).toMatch(/系统保留设备名分段/);
    }

    // Non-ASCII and malformed identifiers
    for (const invalid of ['Gray.中文', '中文模块', 'Gray.123Bad', '_Leading.Mod', 'Gray.Dash-Name', "Gray.Prime'"]) {
      expect(validateLeanModuleName(invalid)).toMatch(/非法标识符分段/);
    }

    // Path mismatch against module_name
    expect(validateLeanModuleName('GrayWork.Alpha', 'GrayWork/Beta.lean')).toMatch(/不一致/);

    expect(inferLeanModuleRole('def myConst : Nat := 42\n')).toBe('definitions');
    expect(inferLeanModuleRole('noncomputable def f : Nat := 1\n')).toBe('definitions');
    expect(inferLeanModuleRole('structure Box where\n  val : Nat\n')).toBe('definitions');
    expect(inferLeanModuleRole('-- def fake : Nat := 1\n/- structure Ignored -/\ntheorem ok : True := trivial\n')).toBe('proof');
    expect(inferLeanModuleRole('def myConst : Nat := 42\n', true)).toBe('proof');
  });
});

describe('Workbench · default channel backward compatibility', () => {
  it('submits <= 2 MiB draft through canonical MCP submit_proof(mode="draft") and intercepts > 2 MiB with PMEV guidance', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      makeRoutes({
        'POST /mcp': {
          body: {
            jsonrpc: '2.0',
            id: 1,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ ok: true, backend: 'lean4', duration_ms: 120 }) }],
            },
          },
        },
      }),
    );

    renderWorkbench();
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.change(editor, { target: { value: 'by\n  rfl' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));

    expect(await screen.findByText('编译通过')).toBeInTheDocument();
    const mcpPosts = calls.filter((c) => c.method === 'POST' && c.path === '/mcp');
    expect(mcpPosts).toHaveLength(1);
    expect(mcpPosts[0].body).toMatchObject({
      params: {
        name: 'submit_proof',
        arguments: {
          mode: 'draft',
          node_id: 'n-leased',
          proof_body: 'by\n  rfl',
          agent_id: 'bob:prover-1',
        },
      },
    });
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);

    // > 2 MiB in default channel must be intercepted on frontend before sending any new network call
    const overTwoMiB = `by\n${' '.repeat(DEFAULT_SINGLE_FILE_MAX_BYTES)}`;
    fireEvent.change(editor, { target: { value: overTwoMiB } });
    expect(await screen.findByText(/超过标准单文件通道 2\.0 MiB 上限/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/mcp')).toHaveLength(1);
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);
    expect(screen.getAllByText(/请切换至「🧪 PMEV 灰测通道」/).length).toBeGreaterThan(0);
  });
});

describe('Workbench · PMEV 8 MiB large single-file submission & paired submission_id ([F-03A], [F-03B])', () => {
  it('submits an exact 8 MiB single-file proof via gzipped POST /api/verification-jobs with paired (lease_epoch, submission_id) and blocks > 8 MiB', async () => {
    writeStoredToken('tok-prover');
    let pollCount = 0;
    const { calls, fetchMock } = mockHost(
      makeRoutes({
        'POST /api/verification-jobs': (init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as CreateVerificationJobBody;
          const pairingError = enforceHostPairedSubmission(parsed);
          if (pairingError) return pairingError;
          return {
            status: 202,
            body: {
              job_id: 'vj_88888888888888888888888888888888',
              status: 'pending',
              pending: true,
              operation: parsed.operation,
              node_id: parsed.node_id,
              node_version: 1,
              lease_epoch: 3,
              submission_id: parsed.submission_id,
            },
          };
        },
        'GET /api/verification-jobs/vj_88888888888888888888888888888888': () => {
          pollCount += 1;
          return {
            body: {
              job_id: 'vj_88888888888888888888888888888888',
              status: 'completed',
              pending: false,
              operation: 'verify_draft',
              node_id: 'n-leased',
              node_version: 1,
              lease_epoch: 3,
              result: { ok: true, backend: 'pmev-lean4', duration_ms: 950 },
            },
          };
        },
      }),
    );

    renderWorkbench();
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.click(screen.getByRole('button', { name: '🧪 PMEV 灰测通道' }));

    const exactEightMiB = 'a'.repeat(PMEV_SINGLE_FILE_MAX_BYTES);
    fireEvent.change(editor, { target: { value: exactEightMiB } });

    const meterRegion = screen.getByRole('region', { name: 'PMEV 单文件配额仪表' });
    expect(meterRegion).toHaveTextContent('8.00 MiB / 8.0 MiB');
    expect(meterRegion).toHaveTextContent('≥ 16 GiB');

    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));

    expect(await screen.findByText('等待验证结果 · vj_88888888888888888888888888888888')).toBeInTheDocument();
    const jobPosts = calls.filter((c) => c.method === 'POST' && c.path === '/api/verification-jobs');
    expect(jobPosts).toHaveLength(1);
    const postedBody = jobPosts[0].body as CreateVerificationJobBody;
    expect(postedBody.operation).toBe('verify_draft');
    expect(postedBody.verifier_channel).toBe('pmev');
    expect(postedBody.node_id).toBe('n-leased');
    expect(postedBody.agent_id).toBe('bob:prover-1');
    expect(postedBody.lease_epoch).toBe(3);
    expect(typeof postedBody.submission_id).toBe('string');
    expect(postedBody.submission_id).toMatch(PMEV_SUBMISSION_ID_RE);
    expect(postedBody.proof_body?.length).toBe(PMEV_SINGLE_FILE_MAX_BYTES);

    // Verify wire request was gzip-compressed by ApiClient ([F-03B])
    const rawWireCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/verification-jobs'));
    expect(rawWireCall).toBeDefined();
    const rawInit = rawWireCall![1] as RequestInit;
    expect((rawInit.headers as Record<string, string>)['Content-Encoding']).toBe('gzip');
    expect(rawInit.body).toBeInstanceOf(Uint8Array);
    expect((rawInit.body as Uint8Array).byteLength).toBeLessThan(64 * 1024);

    // Poll completion via GET /api/verification-jobs/:jobId
    fireEvent.click(screen.getByRole('button', { name: '查询验证结果' }));
    expect(await screen.findByText('编译通过')).toBeInTheDocument();
    expect(pollCount).toBe(1);

    // > 8 MiB (8 MiB + 1 byte) must be intercepted on frontend before any additional POST
    fireEvent.change(editor, { target: { value: `${exactEightMiB}x` } });
    expect(await screen.findByText('超过 PMEV 单文件 8.0 MiB 上限')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '提交正式证明' }));
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/verification-jobs')).toHaveLength(1);
  });

  it('omits both lease_epoch and submission_id when a legacy task summary omits lease_epoch ([F-03A])', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      makeRoutes(
        {
          'POST /api/verification-jobs': (init) => {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as CreateVerificationJobBody;
            const pairingError = enforceHostPairedSubmission(parsed);
            if (pairingError) return pairingError;
            return {
              status: 202,
              body: {
                job_id: 'vj_legacy00000000000000000000000001',
                status: 'completed',
                pending: false,
                operation: parsed.operation,
                node_id: parsed.node_id,
                result: { ok: true, backend: 'pmev-lean4', duration_ms: 80 },
              },
            };
          },
        },
        null,
      ),
    );

    renderWorkbench();
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.click(screen.getByRole('button', { name: '🧪 PMEV 灰测通道' }));
    fireEvent.change(editor, { target: { value: 'by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));

    expect(await screen.findByText('编译通过')).toBeInTheDocument();
    const postedBody = calls.find((c) => c.path === '/api/verification-jobs')?.body as CreateVerificationJobBody;
    expect(postedBody.lease_epoch).toBeUndefined();
    expect(postedBody.submission_id).toBeUndefined();
  });
});

describe('Workbench · PMEV multi-file .lean package & quota validation', () => {
  it('imports multiple .lean files, tracks real-time gauges, shows > 512 KiB soft split hint, and submits verify_draft & submit_proof with paired (lease_epoch, submission_id), verifier_channel="pmev", and modules', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      makeRoutes({
        'POST /api/verification-jobs': (init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as CreateVerificationJobBody;
          const pairingError = enforceHostPairedSubmission(parsed);
          if (pairingError) return pairingError;
          return {
            status: 202,
            body: {
              job_id: parsed.operation === 'submit_proof'
                ? 'vj_formal00000000000000000000000001'
                : 'vj_draft000000000000000000000000001',
              status: 'completed',
              pending: false,
              operation: parsed.operation,
              node_id: parsed.node_id,
              node_version: 1,
              lease_epoch: 3,
              submission_id: parsed.submission_id,
              result: { ok: true, backend: 'pmev-dag-l2', duration_ms: 1420 },
            },
          };
        },
      }),
    );

    renderWorkbench();
    await screen.findByLabelText(/草稿 Lean 代码/);

    fireEvent.click(screen.getByRole('button', { name: '🧪 PMEV 灰测通道' }));
    fireEvent.click(screen.getByRole('button', { name: /多文件模块包模式/ }));

    const fileInput = screen.getByLabelText('批量选择 .lean 文件');
    const bigProofBody = `theorem GrayWork.LemmaA.ok : myConst = 42 := rfl\n-- ${'p'.repeat(600 * 1024)}`;
    const files = [
      makeLeanFile('def myConst : Nat := 42\n', 'Defs.lean', 'GrayWork/Defs.lean'),
      makeLeanFile(bigProofBody, 'LemmaA.lean', 'GrayWork/LemmaA.lean'),
      makeLeanFile(
        'theorem GrayWork.Root.main : myConst + 0 = 42 := by simpa using GrayWork.LemmaA.ok\n',
        'Root.lean',
        'GrayWork/Root.lean',
      ),
    ];

    fireEvent.change(fileInput, { target: { files } });

    const meters = await screen.findByRole('region', { name: 'PMEV 体积与配额仪表' });
    await waitFor(() => expect(meters).toHaveTextContent('3 / 64'));
    expect(meters).toHaveTextContent('/ 2.0 MiB');
    expect(meters).toHaveTextContent('/ 4.0 MiB');
    expect(meters).toHaveTextContent('/ 16.0 MiB');

    // > 512 KiB proof module shows gentle split hint without blocking submission
    expect(meters).toHaveTextContent(/温和拆分建议.*GrayWork\.LemmaA/);
    expect(screen.queryByText(/PMEV 多文件配额超限/)).toBeNull();

    // Submit draft (`verify_draft`)
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByText('编译通过')).toBeInTheDocument();

    // Switch root module explicitly to LemmaA and back to Root, then submit formal proof (`submit_proof`)
    fireEvent.click(screen.getByRole('tab', { name: /GrayWork\.LemmaA/ }));
    fireEvent.click(screen.getByLabelText('设为根模块（is_root）'));
    fireEvent.click(screen.getByRole('tab', { name: /GrayWork\.Root/ }));
    fireEvent.click(screen.getByLabelText('设为根模块（is_root）'));

    fireEvent.click(screen.getByRole('button', { name: '提交正式证明' }));
    expect(await screen.findByText('正式证明验证通过')).toBeInTheDocument();

    const jobPosts = calls.filter((c) => c.method === 'POST' && c.path === '/api/verification-jobs');
    expect(jobPosts).toHaveLength(2);

    const draftBody = jobPosts[0].body as CreateVerificationJobBody;
    expect(draftBody.operation).toBe('verify_draft');
    expect(draftBody.verifier_channel).toBe('pmev');
    expect(draftBody.lease_epoch).toBe(3);
    expect(draftBody.submission_id).toMatch(/^web_draft_e3_/);
    expect(draftBody.submission_id).toMatch(PMEV_SUBMISSION_ID_RE);
    expect(draftBody.modules).toHaveLength(3);
    expect(draftBody.modules?.[0]).toMatchObject({
      module_name: 'GrayWork.Defs',
      path: 'GrayWork/Defs.lean',
      role: 'definitions',
    });
    expect(draftBody.modules?.[1]).toMatchObject({
      module_name: 'GrayWork.LemmaA',
      path: 'GrayWork/LemmaA.lean',
      role: 'proof',
    });
    expect(draftBody.modules?.[2]).toMatchObject({
      module_name: 'GrayWork.Root',
      path: 'GrayWork/Root.lean',
      role: 'proof',
      is_root: true,
    });

    const formalBody = jobPosts[1].body as CreateVerificationJobBody;
    expect(formalBody.operation).toBe('submit_proof');
    expect(formalBody.verifier_channel).toBe('pmev');
    expect(formalBody.lease_epoch).toBe(3);
    expect(formalBody.submission_id).toMatch(/^web_final_e3_/);
    expect(formalBody.submission_id).toMatch(PMEV_SUBMISSION_ID_RE);
    expect(formalBody.submission_id).not.toBe(draftBody.submission_id);
    expect(formalBody.modules?.find((m) => m.is_root)?.module_name).toBe('GrayWork.Root');
  });

  it('intercepts > 64 modules, > 2.0 MiB definitions budget, > 4.0 MiB single module, and > 16.0 MiB total source on the frontend', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      makeRoutes({
        'POST /api/verification-jobs': {
          status: 202,
          body: { job_id: 'vj_should_not_be_called000000000001', pending: true },
        },
      }),
    );

    renderWorkbench();
    await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.click(screen.getByRole('button', { name: '🧪 PMEV 灰测通道' }));
    fireEvent.click(screen.getByRole('button', { name: /多文件模块包模式/ }));

    const fileInput = screen.getByLabelText('批量选择 .lean 文件');

    // 1) > 64 modules (65 modules)
    const sixtyFiveFiles = Array.from({ length: 65 }, (_, idx) =>
      makeLeanFile(`theorem m_${idx} : True := trivial\n`, `M${idx}.lean`, `GrayWork/M${idx}.lean`),
    );
    fireEvent.change(fileInput, { target: { files: sixtyFiveFiles } });
    const meters = await screen.findByRole('region', { name: 'PMEV 体积与配额仪表' });
    await waitFor(() => expect(meters).toHaveTextContent('65 / 64'));
    expect(meters).toHaveTextContent(/模块数超限（65 \/ 64）/);
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);

    // 2) > 2.0 MiB definitions budget
    fireEvent.click(screen.getByRole('button', { name: '重置模块包' }));
    const overDefCode = `def heavyTable : Nat := 1\n-- ${'d'.repeat(PMEV_DEFINITIONS_BUDGET_MAX_BYTES)}`;
    fireEvent.change(fileInput, {
      target: {
        files: [
          makeLeanFile(overDefCode, 'HeavyDefs.lean', 'GrayWork/HeavyDefs.lean'),
          makeLeanFile('theorem ok : True := trivial\n', 'Root.lean', 'GrayWork/Root.lean'),
        ],
      },
    });
    await waitFor(() => expect(meters).toHaveTextContent(/定义模块体积预算超限（definitions_budget_exceeded）/));
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);

    // 3) > 4.0 MiB single module
    fireEvent.click(screen.getByRole('button', { name: '重置模块包' }));
    const overSingleModule = `theorem huge : True := trivial\n-- ${'x'.repeat(PMEV_MULTIFILE_SINGLE_MODULE_MAX_BYTES)}`;
    fireEvent.change(fileInput, {
      target: {
        files: [makeLeanFile(overSingleModule, 'Root.lean', 'GrayWork/Root.lean')],
      },
    });
    await waitFor(() => expect(meters).toHaveTextContent(/单模块体积超限/));
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);

    // 4) > 16.0 MiB total source across valid (<= 4.0 MiB) proof modules
    fireEvent.click(screen.getByRole('button', { name: '重置模块包' }));
    const chunk3_5MiB = `theorem part : True := trivial\n-- ${'p'.repeat(Math.floor(3.5 * MIB))}`;
    fireEvent.change(fileInput, {
      target: {
        files: [
          makeLeanFile(chunk3_5MiB, 'P1.lean', 'GrayWork/P1.lean'),
          makeLeanFile(chunk3_5MiB, 'P2.lean', 'GrayWork/P2.lean'),
          makeLeanFile(chunk3_5MiB, 'P3.lean', 'GrayWork/P3.lean'),
          makeLeanFile(chunk3_5MiB, 'P4.lean', 'GrayWork/P4.lean'),
          makeLeanFile(chunk3_5MiB, 'Root.lean', 'GrayWork/Root.lean'),
        ],
      },
    });
    await waitFor(() => expect(meters).toHaveTextContent(/总源码体积超限/));
    fireEvent.click(screen.getByRole('button', { name: '提交正式证明' }));
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);
  });

  it('intercepts case-insensitive duplicate module names, RESERVED_ROOTS, and non-ASCII module names on the frontend ([F-09])', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      makeRoutes({
        'POST /api/verification-jobs': {
          status: 202,
          body: { job_id: 'vj_should_not_be_called000000000002', pending: true },
        },
      }),
    );

    renderWorkbench();
    await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.click(screen.getByRole('button', { name: '🧪 PMEV 灰测通道' }));
    fireEvent.click(screen.getByRole('button', { name: /多文件模块包模式/ }));

    const fileInput = screen.getByLabelText('批量选择 .lean 文件');
    const meters = await screen.findByRole('region', { name: 'PMEV 体积与配额仪表' });

    // 1) Case-insensitive collision: `Gray.A` + `gray.a`
    fireEvent.change(fileInput, {
      target: {
        files: [
          makeLeanFile('theorem a1 : True := trivial\n', 'A.lean', 'Gray/A.lean'),
          makeLeanFile('theorem a2 : True := trivial\n', 'a.lean', 'gray/a.lean'),
        ],
      },
    });
    await waitFor(() => expect(meters).toHaveTextContent(/模块名大小写冲突：「gray\.a」与「Gray\.A」/));
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);

    // 2) Reserved top-level roots: `PmSeal.Foo`, `Init.Bar`, `Main`
    for (const [filename, relPath, expectedPrefix] of [
      ['Foo.lean', 'PmSeal/Foo.lean', 'PmSeal'],
      ['Bar.lean', 'Init/Bar.lean', 'Init'],
      ['Main.lean', 'Main.lean', 'Main'],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name: '重置模块包' }));
      fireEvent.change(fileInput, {
        target: {
          files: [makeLeanFile('theorem t : True := trivial\n', filename, relPath)],
        },
      });
      await waitFor(() =>
        expect(meters).toHaveTextContent(new RegExp(`使用了保留根命名空间前缀「${expectedPrefix}」`)),
      );
      fireEvent.click(screen.getByRole('button', { name: '提交正式证明' }));
      expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);
    }

    // 3) Non-ASCII module name (`GrayWork/引理一.lean`)
    fireEvent.click(screen.getByRole('button', { name: '重置模块包' }));
    fireEvent.change(fileInput, {
      target: {
        files: [makeLeanFile('theorem t : True := trivial\n', '引理一.lean', 'GrayWork/引理一.lean')],
      },
    });
    await waitFor(() => expect(meters).toHaveTextContent(/包含非法标识符分段「引理一」/));
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);
  });
});

describe('Workbench · PMEV structured backend error presentation', () => {
  it('renders structured alert for 429 PMEV_GRAYSCALE_INFLIGHT_LIMIT and 400 definitions_budget_exceeded', async () => {
    writeStoredToken('tok-prover');
    let mode: 'inflight' | 'budget' = 'inflight';
    mockHost(
      makeRoutes({
        'POST /api/verification-jobs': (init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as CreateVerificationJobBody;
          const pairingError = enforceHostPairedSubmission(parsed);
          if (pairingError) return pairingError;
          if (mode === 'inflight') {
            return {
              status: 429,
              body: {
                error: 'PMEV_GRAYSCALE_INFLIGHT_LIMIT',
                detail: 'member bob already has 1 pending PMEV large job',
                retry_after_seconds: 20,
              },
            };
          }
          return {
            status: 400,
            body: {
              error: 'definitions_budget_exceeded',
              detail: 'definitions total 2359296 > 2097152',
            },
          };
        },
      }),
    );

    renderWorkbench();
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.click(screen.getByRole('button', { name: '🧪 PMEV 灰测通道' }));
    fireEvent.change(editor, { target: { value: 'by\n  trivial' } });

    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    const draftSection = screen.getByRole('region', { name: '草稿验证' });
    const inflightAlert = await within(draftSection).findByRole('alert');
    expect(inflightAlert).toHaveTextContent('PMEV 灰测在途并发已达上限');
    expect(inflightAlert).toHaveTextContent('429 · PMEV_GRAYSCALE_INFLIGHT_LIMIT');
    expect(inflightAlert).toHaveTextContent(/同一成员同时最多允许 1 单/);
    expect(inflightAlert).toHaveTextContent(/全站同时最多允许 3 单/);
    expect(inflightAlert).toHaveTextContent(/20 秒后/);

    mode = 'budget';
    fireEvent.change(editor, { target: { value: 'by\n  rfl' } });
    fireEvent.click(screen.getByRole('button', { name: '提交正式证明' }));
    const budgetAlert = await within(draftSection).findByRole('alert');
    expect(budgetAlert).toHaveTextContent('定义模块体积预算超限');
    expect(budgetAlert).toHaveTextContent('400 · definitions_budget_exceeded');
    expect(budgetAlert).toHaveTextContent(/2\.0 MiB/);
    expect(budgetAlert).toHaveTextContent('definitions total 2359296 > 2097152');
  });

  it('supports drag-and-drop .lean upload, online module Tab add/edit/delete, synced path, missing-root & duplicate-name checks, and 503 pmev_grayscale_unavailable alert', async () => {
    writeStoredToken('tok-prover');
    let failUnavailable = true;
    const { calls } = mockHost(
      makeRoutes({
        'POST /api/verification-jobs': (init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as CreateVerificationJobBody;
          const pairingError = enforceHostPairedSubmission(parsed);
          if (pairingError) return pairingError;
          if (failUnavailable) {
            return {
              status: 503,
              body: { error: 'pmev_grayscale_unavailable' },
            };
          }
          return {
            status: 202,
            body: {
              job_id: 'vj_dnd00000000000000000000000000001',
              status: 'completed',
              pending: false,
              operation: parsed.operation,
              node_id: parsed.node_id,
              node_version: 1,
              lease_epoch: 3,
              submission_id: parsed.submission_id,
              result: { ok: true, backend: 'pmev-dag-l2', duration_ms: 610 },
            },
          };
        },
      }),
    );

    renderWorkbench();
    await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.click(screen.getByRole('button', { name: '🧪 PMEV 灰测通道' }));
    fireEvent.click(screen.getByRole('button', { name: /多文件模块包模式/ }));

    // Drag and drop a .lean file onto the dropzone
    const dropzone = screen.getByLabelText('多文件 .lean 导入区');
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [makeLeanFile('def baseVal : Nat := 7\n', 'Base.lean', 'GrayWork/Base.lean')],
      },
    });

    const meters = await screen.findByRole('region', { name: 'PMEV 体积与配额仪表' });
    await waitFor(() => expect(meters).toHaveTextContent('1 / 64'));

    // Add a second online module tab, fill metadata, test missing root & duplicate name checks
    fireEvent.click(screen.getByRole('button', { name: '+ 新增模块' }));
    expect(meters).toHaveTextContent('2 / 64');

    const nameInput = screen.getByLabelText(/模块名（module_name）/);
    const codeInput = screen.getByLabelText(/模块 Lean 源码（code）/);
    fireEvent.change(nameInput, { target: { value: 'GrayWork.Base' } });
    fireEvent.change(codeInput, { target: { value: 'theorem main_ok : baseVal = 7 := rfl\n' } });

    // Duplicate module_name intercepted on frontend (single deduplicated alert)
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByText(/模块名重复：「GrayWork\.Base」/)).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);

    // Fix module name (auto-syncing path to GrayWork/Main.lean), uncheck root on all modules -> missing is_root intercepted
    fireEvent.change(nameInput, { target: { value: 'GrayWork.Main' } });
    expect(screen.getByLabelText(/文件路径（path/)).toHaveValue('GrayWork/Main.lean');
    fireEvent.click(screen.getByRole('tab', { name: /GrayWork\.Base/ }));
    fireEvent.click(screen.getByLabelText('设为根模块（is_root）'));
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByText(/多文件模式必须标记 1 个根模块（is_root）/)).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/verification-jobs')).toBe(false);

    // Mark GrayWork.Main as root and fill optional deps/imports/signatures
    fireEvent.click(screen.getByRole('tab', { name: /GrayWork\.Main/ }));
    fireEvent.click(screen.getByLabelText('设为根模块（is_root）'));
    fireEvent.click(screen.getByText(/可选清单字段/));
    fireEvent.change(screen.getByLabelText('外部库导入（imports）'), { target: { value: 'Init' } });
    fireEvent.change(screen.getByLabelText('包内模块依赖（deps）'), { target: { value: 'GrayWork.Base' } });
    fireEvent.change(screen.getByLabelText(/导出定理声明头/), {
      target: { value: 'theorem main_ok : baseVal = 7' },
    });

    // First attempt returns 503 pmev_grayscale_unavailable -> structured alert
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    const draftSection = screen.getByRole('region', { name: '草稿验证' });
    const unavailAlert = await within(draftSection).findByRole('alert');
    expect(unavailAlert).toHaveTextContent('503 · pmev_grayscale_unavailable');
    expect(unavailAlert).toHaveTextContent(/不会自动降级至旧验证池/);

    // Retry when service recovers -> succeeds with full optional manifest fields & synced path
    failUnavailable = false;
    fireEvent.change(codeInput, { target: { value: 'theorem main_ok : baseVal = 7 := by rfl\n' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByText('编译通过')).toBeInTheDocument();

    const jobPosts = calls.filter((c) => c.method === 'POST' && c.path === '/api/verification-jobs');
    expect(jobPosts).toHaveLength(2);
    const secondBody = jobPosts[1].body as CreateVerificationJobBody;
    expect(secondBody.lease_epoch).toBe(3);
    expect(secondBody.submission_id).toMatch(PMEV_SUBMISSION_ID_RE);
    expect(secondBody.modules?.[1]).toMatchObject({
      module_name: 'GrayWork.Main',
      path: 'GrayWork/Main.lean',
      role: 'proof',
      is_root: true,
      imports: ['Init'],
      deps: ['GrayWork.Base'],
      signatures: ['theorem main_ok : baseVal = 7'],
    });

    // Delete module tab reduces module count cleanly
    fireEvent.click(screen.getByRole('button', { name: '删除此模块' }));
    expect(meters).toHaveTextContent('1 / 64');
  });
});
