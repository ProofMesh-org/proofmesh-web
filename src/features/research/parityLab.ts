/* Official LAMPAS project configuration & workbench manifest.
 *
 * Keeps the formal project identity, pinned parity-725 bench.json v0.1.0
 * manifest (byte-equivalent to ProofMesh-Bench-LAMPAS/bench.json) and starter
 * probe template in one place. All Host URL paths come from src/api/endpoints.ts
 * so the URL seam contract stays intact. */

import { paths } from '@/api/endpoints';
import type { BenchManifest, CreateProjectWorkBody } from '@/api/types';

export const PARITY_LAB_PROJECT_ID = 'parity-lab-1218';
export const PARITY_LAB_TITLE = 'LAMPAS · 奇偶性障碍研究项目';
export const PARITY_LAB_NAV_LABEL = 'LAMPAS';
export const PARITY_LAB_BENCH_ID = 'parity-725';
export const PARITY_LAB_MANIFEST_VERSION = '0.1.0';
export const PARITY_LAB_REPO_URL = 'https://github.com/ProofMesh-org/ProofMesh-Bench-LAMPAS';

export const PARITY_LAB_DIRECTIONS = [
  {
    id: 'A',
    label: '大规模组合搜索，绕过奇偶墙',
    description: '从 1+1 精确命题反向拆出条件，同时从已有定理正向推导；A1 找同权重的 1+2 定量下界，A2 找半素数污染上界或可接回的充分条件。',
  },
  {
    id: 'B',
    label: '发明工具，正面突破奇偶墙',
    description: '找出多条路线共有的缺口，提出新统计量、双线性估计或表示并严格检验；B1 构造机制不同的候选，B2 公开样本复算、找反例和修订。',
  },
] as const;

export const PARITY_LAB_MANIFEST: BenchManifest = {
  schema_version: 1,
  bench_id: PARITY_LAB_BENCH_ID,
  // Preserve the exact v0.1.0 manifest used by existing workbench bindings.
  display_name: '725 实验研究台',
  version: PARITY_LAB_MANIFEST_VERSION,
  work_kinds: {
    hypothesis_probe: {
      label: 'hypothesis_probe',
    },
  },
  delivery_kinds: {
    probe_report: {
      auto_verify_capability: 'lab725:holdout-check',
      auto_accept_on_verify_pass: false,
    },
  },
};

const BASELINE_FIXTURE = 'rust/crates/pm-parity-lab/tests/fixtures/reflection_small.v02.json';

// Omitting runner_verification would enqueue a legacy job with no frozen
// Runner input. The explorer only needs an excerpt and independent review.
export const PARITY_LAB_DEFAULT_WORK: CreateProjectWorkBody = {
  work_id: 'probe-reflection-001',
  bench_id: PARITY_LAB_BENCH_ID,
  manifest_version: PARITY_LAB_MANIFEST_VERSION,
  kind: 'hypothesis_probe',
  title: '基线探针：reflection_small explore（N ≤ 1006）',
  spec: {
    runner_verification: 'manual',
    candidate_fixture: BASELINE_FIXTURE,
    max_n: 1006,
    split: 'explore',
    timeout_secs: 10,
    note: '探索基线只做人工复核。报告保持 numerical / unverified，需由非作者规划者复核后才允许下游引用。',
  },
};

// Bench-LAMPAS contracts/runner-v1/examples/parity725-job.json. Host assigns
// the job identity. The Worker uses a repo-relative path, never a Web URL.
export const PARITY_LAB_AUTO_SPEC = {
  runner_verification: 'automatic',
  runner_v1: {
    runner_kind: 'parity_725',
    timeout_secs: 10,
    resource_limits: { max_memory_mb: 256, max_cpus: 1, max_output_bytes: 65_536, network: 'none' },
    params: {
      track: 'B',
      compute_tier: 'lite',
      candidate_path: BASELINE_FIXTURE,
      max_n: 1006,
      split: 'explore',
    },
  },
  note: '按冻结参数独立复算探索基线。请非作者规划者比对报告，复算成功仍保留 numerical / unverified。',
};

export function isParityLabProject(projectId: string | undefined): boolean {
  return projectId === PARITY_LAB_PROJECT_ID;
}

export function buildParityLabCliSnippet(origin: string, projectId: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const projectBase = `${cleanOrigin}${paths.memberProject(projectId)}`;
  return [
    '# 1. 在算力机拉取 LAMPAS 研究台并运行基线数值探针（需 Rust 1.88+）',
    `git clone -b dev ${PARITY_LAB_REPO_URL}.git && cd ProofMesh-Bench-LAMPAS`,
    'cargo run -q --locked --manifest-path rust/Cargo.toml -p pm-parity-lab -- \\',
    '  run rust/crates/pm-parity-lab/tests/fixtures/reflection_small.v02.json \\',
    '  --max-n 1006 --split explore --timeout-secs 10 > /tmp/probe_raw.json',
    '',
    '# 2. 抽取规范 11 键报告摘要（UTF-8 + 末尾 LF，上限 64 KiB）',
    "jq -S '{candidate_id,config_sha256,source_sha256,split,samples:[.rows[].N],",
    "        control_precondition_match,rough_control_verdict,proof_status,",
    "        deduction,missing_inputs,report_sha256}' /tmp/probe_raw.json > /tmp/probe_excerpt.json",
    '',
    '# 3. 查询可认领工单（仅通过具名成员 PAT 访问，绝不直连数据库）',
    `curl -fsS -H "Authorization: Bearer $PM_AUTHOR_TOKEN" "${projectBase}/work?claimable=true"`,
  ].join('\n');
}
