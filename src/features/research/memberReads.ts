import { reads, type Reader } from '@/api/endpoints';
import type { ProjectVisibility } from '@/api/types';
import { retryTransientRead } from '@/core/retry';
import {
  RESEARCH_PROJECTS_MAX_ATTEMPTS,
  RESEARCH_PROJECTS_RETRY_DELAYS_MS,
  RESEARCH_PROJECTS_TIMEOUT_MS,
} from './catalog';

/* v4 project reads (migration 0018). Public projects are readable anonymously;
 * private projects stay 404 for callers outside their member list. The parsers
 * only trust fields the Host contract guarantees and never infer membership. */

function retryMemberRead(
  read: (options: { signal: AbortSignal; timeoutMs: number; noCache: boolean }) => Promise<unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  return retryTransientRead(
    (attempt) =>
      read({
        signal: attempt,
        timeoutMs: RESEARCH_PROJECTS_TIMEOUT_MS,
        noCache: false,
      }),
    signal,
    { attempts: RESEARCH_PROJECTS_MAX_ATTEMPTS, delaysMs: RESEARCH_PROJECTS_RETRY_DELAYS_MS },
  );
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function integer(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

function visibility(value: unknown): ProjectVisibility | null {
  return value === 'public' || value === 'private' ? value : null;
}

function validPage(ids: string[], next: unknown, after?: string): next is string | null {
  return new Set(ids).size === ids.length && !ids.includes(after ?? '')
    && (next === null || (text(next) && next === ids.at(-1)));
}

const BAD_PROJECT_PAGE = '项目响应格式不符合 v4 契约，请确认 Host 版本。';
const BAD_COLLECTION = '列表响应格式不符合 v4 契约，请确认 Host 版本。';

/* ------------------------------- projects ------------------------------- */

export type ProjectSummary = {
  project_id: string;
  title: string;
  owner_id: string;
  visibility: ProjectVisibility;
};

export type ProjectBench = {
  bench_id: string;
  enabled: boolean;
  manifest_version: string;
  revision?: number;
  manifest?: unknown;
};

export type ProjectDetail = ProjectSummary & { benches: ProjectBench[] };
export type ProjectPage = { items: ProjectSummary[]; next_after: string | null };

function parseProjectSummary(value: unknown): ProjectSummary | null {
  if (!record(value)) return null;
  const vis = visibility(value.visibility);
  if (!vis || !text(value.project_id) || !text(value.title) || !text(value.owner_id)) return null;
  return { project_id: value.project_id, title: value.title, owner_id: value.owner_id, visibility: vis };
}

function parseBench(value: unknown): ProjectBench | null {
  if (!record(value) || !text(value.bench_id) || !text(value.manifest_version)) return null;
  if (typeof value.enabled !== 'boolean') return null;
  if (value.revision !== undefined && !integer(value.revision, 0)) return null;
  const bench: ProjectBench = {
    bench_id: value.bench_id,
    enabled: value.enabled,
    manifest_version: value.manifest_version,
  };
  if (value.revision !== undefined) bench.revision = value.revision as number;
  if ('manifest' in value) bench.manifest = value.manifest;
  return bench;
}

export async function readProjectList(
  client: Reader,
  signal: AbortSignal,
  after?: string,
): Promise<ProjectPage> {
  const data = await retryMemberRead((opts) => reads.memberProjects(client, after, opts), signal);
  if (record(data) && Array.isArray(data.items)) {
    const items: ProjectSummary[] = [];
    for (const raw of data.items) {
      const parsed = parseProjectSummary(raw);
      if (!parsed) throw new Error(BAD_PROJECT_PAGE);
      items.push(parsed);
    }
    if (validPage(items.map((item) => item.project_id), data.next_after, after)) {
      return { items, next_after: data.next_after };
    }
  }
  throw new Error(BAD_PROJECT_PAGE);
}

export async function readProjectDetail(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
): Promise<ProjectDetail> {
  const data = await retryMemberRead((opts) => reads.memberProject(client, projectId, opts), signal);
  const summary = parseProjectSummary(data);
  if (
    summary &&
    summary.project_id === projectId &&
    record(data) &&
    Array.isArray(data.benches)
  ) {
    const benches: ProjectBench[] = [];
    for (const raw of data.benches) {
      const bench = parseBench(raw);
      if (!bench) throw new Error(BAD_PROJECT_PAGE);
      benches.push(bench);
    }
    return { ...summary, benches };
  }
  throw new Error(BAD_PROJECT_PAGE);
}

/* -------------------------------- work ---------------------------------- */

type WorkSource = Record<string, unknown> & { delivery_id: string; version: number };

// Native Hosts also expose the first source through the legacy singular fields.
// Prefer the complete list, never count the compatibility alias twice.
function workSources(raw: unknown, fallback: unknown, projectId: string): WorkSource[] | null {
  if (raw != null && !Array.isArray(raw)) return null;
  const rows = Array.isArray(raw) && raw.length ? raw : fallback == null ? [] : [fallback];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!record(row) || !text(row.delivery_id) || !integer(row.version, 1)
      || (row.project_id !== undefined && row.project_id !== projectId)) return null;
    const key = JSON.stringify([row.delivery_id, row.version]);
    if (seen.has(key)) return null;
    seen.add(key);
  }
  return rows as WorkSource[];
}

export type WorkSummary = {
  project_id: string;
  work_id: string;
  title: string;
  kind: string;
  bench_id: string;
  manifest_version: string;
  work_version: number;
  lease_epoch: number;
  enabled: boolean;
  status: string;
  claimable: boolean;
  delivery_id: string | null;
  sources: WorkSource[];
  verification_status: string;
};

export type ClaimableWork = WorkSummary;
export type WorkPage = { items: WorkSummary[]; next_after: string | null };

export type WorkDetail = {
  project_id: string;
  work_id: string;
  work_version: number;
  bench_id: string;
  manifest_version: string;
  kind: string;
  title: string;
  status: string;
  enabled: boolean;
  lease_epoch: number;
  verification_status: string;
  spec: unknown;
  manifest?: unknown;
  holder_id: string | null;
  expires_at: number | string | null;
  delivery_id: string | null;
  sources: WorkSource[];
  events: Array<Record<string, unknown>>;
};

function parseWorkSummary(value: unknown, projectId: string): WorkSummary | null {
  if (!record(value) || value.project_id !== projectId) return null;
  if (
    !text(value.work_id) || !text(value.title) || !text(value.kind)
    || !text(value.bench_id) || !text(value.manifest_version)
    || !text(value.status) || !text(value.verification_status)
  ) return null;
  if (
    typeof value.enabled !== 'boolean' || typeof value.claimable !== 'boolean'
    || !integer(value.work_version, 1) || !integer(value.lease_epoch, 0)
  ) return null;
  const legacy = value.source_delivery_id === null && value.source_version === null
    ? null : { delivery_id: value.source_delivery_id, version: value.source_version };
  const sources = workSources(value.sources, legacy, projectId);
  if (!sources) return null;
  if (!(value.delivery_id === null || value.delivery_id === undefined || text(value.delivery_id))) return null;
  return {
    project_id: value.project_id,
    work_id: value.work_id,
    title: value.title,
    kind: value.kind,
    bench_id: value.bench_id,
    manifest_version: value.manifest_version,
    work_version: value.work_version,
    lease_epoch: value.lease_epoch,
    enabled: value.enabled,
    status: value.status,
    claimable: value.claimable,
    delivery_id: (value.delivery_id ?? null) as string | null,
    sources,
    verification_status: value.verification_status,
  };
}

// Only the Host decides claimability. Reject an unfiltered or stale page.
function claimableWork(value: unknown, projectId: string): WorkSummary | null {
  const work = parseWorkSummary(value, projectId);
  return work && work.status === 'OPEN' && work.enabled && work.claimable ? work : null;
}

function workPage(rows: unknown[], next: unknown, after: string | undefined, projectId: string, strict: boolean) {
  const items: WorkSummary[] = [];
  for (const row of rows) {
    const parsed = strict ? claimableWork(row, projectId) : parseWorkSummary(row, projectId);
    if (!parsed) return null;
    items.push(parsed);
  }
  if (!validPage(items.map((item) => item.work_id), next, after)) return null;
  return { items, next_after: next } as WorkPage;
}

/** Full work list for public read-only browsing (claimable filter omitted). */
export async function readWorkList(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
  after?: string,
): Promise<WorkPage> {
  const data = await retryMemberRead((opts) => reads.memberWorkList(client, projectId, after, opts), signal);
  const page = record(data) && Array.isArray(data.items)
    ? workPage(data.items, data.next_after, after, projectId, false)
    : null;
  if (page) return page;
  throw new Error(BAD_COLLECTION);
}

export async function readWorkDetail(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
  workId: string,
): Promise<WorkDetail> {
  const data = await retryMemberRead((opts) => reads.memberWorkDetail(client, projectId, workId, opts), signal);
  const bad = new Error('工作详情响应格式不符合 v4 契约，请确认 Host 版本。');
  if (!record(data) || data.project_id !== projectId || data.work_id !== workId) throw bad;
  if (
    !text(data.bench_id) || !text(data.manifest_version) || !text(data.kind)
    || !text(data.title) || !text(data.status) || !text(data.verification_status)
    || typeof data.enabled !== 'boolean'
    || !integer(data.work_version, 1) || !integer(data.lease_epoch, 0)
  ) throw bad;
  const nullableText = (value: unknown) => value === null || value === undefined || text(value);
  if (!nullableText(data.holder_id) || !nullableText(data.delivery_id)) throw bad;
  if (!(data.expires_at === null || data.expires_at === undefined
    || typeof data.expires_at === 'number' || typeof data.expires_at === 'string')) throw bad;
  const sources = workSources(data.sources, data.source, projectId);
  if (!sources) throw bad;
  if (!Array.isArray(data.events) || !data.events.every(record)) throw bad;
  return {
    project_id: data.project_id,
    work_id: data.work_id,
    work_version: data.work_version,
    bench_id: data.bench_id,
    manifest_version: data.manifest_version,
    kind: data.kind,
    title: data.title,
    status: data.status,
    enabled: data.enabled,
    lease_epoch: data.lease_epoch,
    verification_status: data.verification_status,
    spec: data.spec,
    ...('manifest' in data ? { manifest: data.manifest } : {}),
    holder_id: (data.holder_id ?? null) as string | null,
    expires_at: (data.expires_at ?? null) as number | string | null,
    delivery_id: (data.delivery_id ?? null) as string | null,
    sources,
    events: data.events as Array<Record<string, unknown>>,
  };
}

/* ------------------------------ deliveries ------------------------------ */

export type DeliverySummary = {
  project_id: string;
  delivery_id: string;
  work_id: string;
  version: number;
  bench_id: string;
  manifest_version: string;
  kind: string;
  author_id: string;
  review_status: string;
  evidence_level: string;
  content_sha256: string;
  is_current: boolean;
  verification_status: string;
};

export type PendingDelivery = DeliverySummary;
export type DeliveryPage = { items: DeliverySummary[]; next_after: string | null };

export type DeliveryDetail = {
  project_id: string;
  delivery_id: string;
  work_id: string;
  bench_id: string;
  manifest_version: string;
  kind: string;
  author_id: string;
  version: number;
  request_id: string;
  lease_epoch: number;
  input_fingerprint: string;
  config_sha256: string;
  content: string;
  content_sha256: string;
  evidence_level: string;
  review_status: string;
  reviewer_id: string | null;
  review_note: string | null;
  verification_status: string;
  runner?: { mode: 'manual' } | { mode: 'automatic'; state: string; outcome: string | null };
};

function parseDeliverySummary(value: unknown, projectId: string): DeliverySummary | null {
  if (!record(value) || value.project_id !== projectId) return null;
  if (
    !text(value.delivery_id) || !text(value.work_id) || !text(value.bench_id)
    || !text(value.manifest_version) || !text(value.kind) || !text(value.author_id)
    || !text(value.review_status) || !text(value.evidence_level)
    || !text(value.content_sha256) || !text(value.verification_status)
    || !integer(value.version, 1) || typeof value.is_current !== 'boolean'
  ) return null;
  return {
    project_id: value.project_id,
    delivery_id: value.delivery_id,
    work_id: value.work_id,
    version: value.version,
    bench_id: value.bench_id,
    manifest_version: value.manifest_version,
    kind: value.kind,
    author_id: value.author_id,
    review_status: value.review_status,
    evidence_level: value.evidence_level,
    content_sha256: value.content_sha256,
    is_current: value.is_current,
    verification_status: value.verification_status,
  };
}

function pendingDelivery(value: unknown, projectId: string): DeliverySummary | null {
  const delivery = parseDeliverySummary(value, projectId);
  return delivery && delivery.is_current && delivery.review_status === 'pending' ? delivery : null;
}

function deliveryPage(rows: unknown[], next: unknown, after: string | undefined, projectId: string, strict: boolean) {
  const items: DeliverySummary[] = [];
  for (const row of rows) {
    const parsed = strict ? pendingDelivery(row, projectId) : parseDeliverySummary(row, projectId);
    if (!parsed) return null;
    items.push(parsed);
  }
  if (!validPage(items.map((item) => item.delivery_id), next, after)) return null;
  return { items, next_after: next } as DeliveryPage;
}

/** Full delivery list for public read-only browsing (pending filter omitted). */
export async function readDeliveryList(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
  after?: string,
): Promise<DeliveryPage> {
  const data = await retryMemberRead((opts) => reads.memberDeliveryList(client, projectId, after, opts), signal);
  const page = record(data) && Array.isArray(data.items)
    ? deliveryPage(data.items, data.next_after, after, projectId, false)
    : null;
  if (page) return page;
  throw new Error(BAD_COLLECTION);
}

export async function readDeliveryDetail(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
  deliveryId: string,
): Promise<DeliveryDetail> {
  const data = await retryMemberRead((opts) => reads.memberDeliveryDetail(client, projectId, deliveryId, opts), signal);
  const bad = new Error('交付详情响应格式不符合 v4 契约，请确认 Host 版本。');
  if (!record(data) || data.project_id !== projectId || data.delivery_id !== deliveryId) throw bad;
  if (
    !text(data.work_id) || !text(data.bench_id) || !text(data.manifest_version)
    || !text(data.kind) || !text(data.author_id) || !text(data.request_id)
    || !text(data.input_fingerprint) || !text(data.config_sha256)
    || typeof data.content !== 'string' || !data.content.trim()
    || !text(data.content_sha256)
    || !text(data.evidence_level) || !text(data.review_status) || !text(data.verification_status)
    || !integer(data.version, 1) || !integer(data.lease_epoch, 0)
  ) throw bad;
  const nullableText = (value: unknown) => value === null || value === undefined || text(value);
  if (!nullableText(data.reviewer_id) || !nullableText(data.review_note)) throw bad;
  // Legacy deliveries omit the Runner fields. Never infer a mode from the
  // manifest, the report body or the verification status.
  let runner: DeliveryDetail['runner'];
  if (data.runner_verification === 'manual') {
    runner = { mode: 'manual' };
  } else if (data.runner_verification === 'automatic') {
    if (!text(data.runner_dispatch_state) || !nullableText(data.runner_outcome)) throw bad;
    runner = {
      mode: 'automatic',
      state: data.runner_dispatch_state,
      outcome: text(data.runner_outcome) ? data.runner_outcome : null,
    };
  }
  return {
    project_id: data.project_id,
    delivery_id: data.delivery_id,
    work_id: data.work_id,
    bench_id: data.bench_id,
    manifest_version: data.manifest_version,
    kind: data.kind,
    author_id: data.author_id,
    version: data.version,
    request_id: data.request_id,
    lease_epoch: data.lease_epoch,
    input_fingerprint: data.input_fingerprint,
    config_sha256: data.config_sha256,
    content: data.content,
    content_sha256: data.content_sha256,
    evidence_level: data.evidence_level,
    review_status: data.review_status,
    reviewer_id: (data.reviewer_id ?? null) as string | null,
    review_note: (data.review_note ?? null) as string | null,
    verification_status: data.verification_status,
    runner,
  };
}

/* --------------------- member action queues (filtered) ------------------ */

export type MemberCollection = 'work' | 'deliveries';
type Page =
  | { kind: 'work'; rows: WorkSummary[]; next: string | null }
  | { kind: 'deliveries'; rows: DeliverySummary[]; next: string | null };

export async function readCollection(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
  kind: MemberCollection,
  after?: string,
): Promise<Page> {
  const data = await retryMemberRead(
    (opts) =>
      kind === 'work'
        ? reads.claimableWork(client, projectId, after, opts)
        : reads.pendingDeliveries(client, projectId, after, opts),
    signal,
  );
  if (record(data) && Array.isArray(data.items)) {
    if (kind === 'work') {
      const page = workPage(data.items, data.next_after, after, projectId, true);
      if (page) return { kind, rows: page.items, next: page.next_after };
    } else {
      const page = deliveryPage(data.items, data.next_after, after, projectId, true);
      if (page) return { kind, rows: page.items, next: page.next_after };
    }
  }
  throw new Error(BAD_COLLECTION);
}

/* ------------------------------ knowledge ------------------------------- */

export type KnowledgeSummary = {
  project_id: string;
  entry_id: string;
  kind: string;
  title: string;
  tags: string[];
  metadata: Record<string, unknown>;
  created_by: string;
  created_at: number | string;
  content_preview: string;
};

export type KnowledgeDetail = Omit<KnowledgeSummary, 'content_preview'> & {
  content: string;
};

export type KnowledgePage = {
  items: KnowledgeSummary[];
  next_after: string | null;
};

function parseTags(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((item) => typeof item === 'string')) return null;
  return value as string[];
}

function parseKnowledgeSummary(value: unknown, projectId: string): KnowledgeSummary | null {
  if (!record(value) || value.project_id !== projectId) return null;
  const tags = parseTags(value.tags);
  if (
    !text(value.entry_id) || !text(value.kind) || !text(value.title) || !text(value.created_by)
    || typeof value.content_preview !== 'string' || !tags || !record(value.metadata)
    || !(typeof value.created_at === 'number' || typeof value.created_at === 'string')
  ) return null;
  return {
    project_id: value.project_id,
    entry_id: value.entry_id,
    kind: value.kind,
    title: value.title,
    tags,
    metadata: value.metadata,
    created_by: value.created_by,
    created_at: value.created_at,
    content_preview: value.content_preview,
  };
}

export async function readKnowledgeList(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
  params: { kind?: string; tag?: string; q?: string; limit?: number; after?: string } = {},
): Promise<KnowledgePage> {
  const data = await retryMemberRead((opts) => reads.memberKnowledgeList(client, projectId, params, opts), signal);
  if (record(data) && Array.isArray(data.items)) {
    const items: KnowledgeSummary[] = [];
    for (const raw of data.items) {
      const parsed = parseKnowledgeSummary(raw, projectId);
      if (!parsed) throw new Error(BAD_COLLECTION);
      items.push(parsed);
    }
    if (validPage(items.map((item) => item.entry_id), data.next_after, params.after)) {
      return { items, next_after: data.next_after };
    }
  }
  throw new Error(BAD_COLLECTION);
}

export async function readKnowledgeDetail(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
  entryId: string,
): Promise<KnowledgeDetail> {
  const data = await retryMemberRead((opts) => reads.memberKnowledgeDetail(client, projectId, entryId, opts), signal);
  const bad = new Error('知识条目响应格式不符合 v4 契约，请确认 Host 版本。');
  if (!record(data) || data.project_id !== projectId || data.entry_id !== entryId) throw bad;
  const tags = parseTags(data.tags);
  if (
    !text(data.kind) || !text(data.title) || !text(data.created_by)
    || typeof data.content !== 'string' || !tags || !record(data.metadata)
    || !(typeof data.created_at === 'number' || typeof data.created_at === 'string')
  ) throw bad;
  return {
    project_id: data.project_id,
    entry_id: data.entry_id,
    kind: data.kind,
    title: data.title,
    content: data.content,
    tags,
    metadata: data.metadata,
    created_by: data.created_by,
    created_at: data.created_at,
  };
}
