import { paths, type Reader } from '@/api/endpoints';
import { retryTransientRead } from '@/core/retry';
import {
  RESEARCH_PROJECTS_MAX_ATTEMPTS,
  RESEARCH_PROJECTS_RETRY_DELAYS_MS,
  RESEARCH_PROJECTS_TIMEOUT_MS,
} from './catalog';

export function readMemberJson(client: Reader, signal: AbortSignal, path: string) {
  return retryTransientRead(
    (attempt) => client.get<unknown>(path, {
      signal: attempt,
      timeoutMs: RESEARCH_PROJECTS_TIMEOUT_MS,
      noCache: true,
    }),
    signal,
    { attempts: RESEARCH_PROJECTS_MAX_ATTEMPTS, delaysMs: RESEARCH_PROJECTS_RETRY_DELAYS_MS },
  );
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type Entry = {
  project_id: string;
  work_id: string;
  bench_id: string;
  manifest_version: string;
  kind: string;
};

export type ClaimableWork = Entry & {
  title: string;
  work_version: number;
  lease_epoch: number;
  source_delivery_id: string | null;
  source_version: number | null;
};

export type PendingDelivery = Entry & {
  delivery_id: string;
  author_id: string;
  version: number;
  evidence_level: string;
  verification_status: string;
};

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function integer(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

function entry(item: unknown, projectId: string): item is Entry & Record<string, unknown> {
  return record(item) && item.project_id === projectId && text(item.work_id)
    && text(item.bench_id) && text(item.manifest_version) && text(item.kind);
}

// Only the Host decides claimability. Reject an unfiltered or stale page.
function claimable(item: unknown, projectId: string): item is ClaimableWork {
  return entry(item, projectId) && item.status === 'OPEN' && item.enabled === true
    && item.claimable === true && text(item.title) && integer(item.work_version, 1)
    && integer(item.lease_epoch, 0)
    && ((item.source_delivery_id === null && item.source_version === null)
      || (text(item.source_delivery_id) && integer(item.source_version, 1)));
}

function pending(item: unknown, projectId: string): item is PendingDelivery {
  return entry(item, projectId) && item.is_current === true && item.review_status === 'pending'
    && text(item.delivery_id) && integer(item.version, 1) && text(item.author_id)
    && text(item.evidence_level) && text(item.verification_status);
}

export type MemberCollection = 'work' | 'deliveries';
type Page =
  | { kind: 'work'; rows: ClaimableWork[]; next: string | null }
  | { kind: 'deliveries'; rows: PendingDelivery[]; next: string | null };

function validPage(ids: string[], next: unknown, after?: string): next is string | null {
  return new Set(ids).size === ids.length && !ids.includes(after ?? '')
    && (next === null || (text(next) && next === ids.at(-1)));
}

export async function readCollection(
  client: Reader,
  signal: AbortSignal,
  projectId: string,
  kind: MemberCollection,
  after?: string,
): Promise<Page> {
  const path = kind === 'work' ? paths.claimableWork(projectId, after) : paths.pendingDeliveries(projectId, after);
  const data = await readMemberJson(client, signal, path);
  if (record(data) && Array.isArray(data.items)) {
    const rows: unknown[] = data.items;
    const next = data.next_after;
    if (kind === 'work' && rows.every((row): row is ClaimableWork => claimable(row, projectId))
        && validPage(rows.map((row) => row.work_id), next, after)) {
      return { kind, rows, next };
    }
    if (kind === 'deliveries' && rows.every((row): row is PendingDelivery => pending(row, projectId))
        && validPage(rows.map((row) => row.delivery_id), next, after)) {
      return { kind, rows, next };
    }
  }
  throw new Error('列表响应格式不符合 v4 契约，请确认 Host 版本。');
}
