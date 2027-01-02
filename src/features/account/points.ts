import type { ApiClient } from '@/api/client';
import { ApiError } from '@/api/client';
import { paths, reads } from '@/api/endpoints';
import type {
  AccountPointsDetails, CreditMember, HistoricalMemberSummary, Leaderboard, PointSource, WorkNodeRef,
} from '@/api/types';
import { isAbortError } from '@/core/hooks';
import { isFiniteNumber } from './format';

const sourceLabels = {
  proof: '已验证叶子',
  decomposition: '采纳拆解',
  handoff: '协助交接',
  research: '研究台交付',
  compute: 'Verifier 算力分',
};

export interface Contribution {
  source: string;
  label: string;
  value: number;
}

async function readAccountLeaderboard(client: ApiClient, signal: AbortSignal) {
  const board = await reads.accountLeaderboard(client, signal);
  if (!Array.isArray(board?.members)) throw new Error('积分榜数据格式不可用');
  return board;
}

async function readAccountPoints(client: ApiClient, memberId: string, signal: AbortSignal) {
  const data = await reads.mePoints(client, signal);
  // Never render an optional adapter response belonging to another identity.
  if (data?.member_id !== memberId) {
    throw new ApiError('积分会话已变更', { status: 403, path: paths.mePoints() });
  }
  return data;
}

async function readPointsSource<T>(read: Promise<T>, recordLimit: (error: ApiError) => void) {
  try {
    return { data: await read, error: null };
  } catch (error) {
    if (isAbortError(error) || (error instanceof ApiError && error.unauthorized)) throw error;
    if (error instanceof ApiError && error.rateLimited) recordLimit(error);
    return { data: null, error };
  }
}

export interface PointsSnapshot {
  board: { data: Leaderboard | null; error: unknown };
  details: AccountPointsDetails | null;
  historicalMember?: HistoricalMemberSummary | null;
}

// Preserve rate limits and denied reads across remounts without storing account data.
const pointsCooldowns = new WeakMap<ApiClient, Map<string, ApiError>>();
type DeniedSnapshot = { detail: boolean; historical: boolean };
const pointsDenials = new WeakMap<ApiClient, Map<string, DeniedSnapshot>>();

export function pointsAccessDenied(client: ApiClient, memberId: string) {
  return pointsDenials.get(client)?.has(memberId.toLowerCase()) ?? false;
}

export function createPointsReader(
  client: ApiClient,
  memberId: string,
  hasDetail: boolean,
  needsHistoricalMember = false,
) {
  const deadlines = pointsCooldowns.get(client) ?? new Map<string, ApiError>();
  pointsCooldowns.set(client, deadlines);
  const denials = pointsDenials.get(client) ?? new Map<string, DeniedSnapshot>();
  pointsDenials.set(client, denials);
  const key = memberId.toLowerCase();
  const retry = { error: null as ApiError | null };
  const recordLimit = (error: ApiError) => {
    if (error.retryAfterAt && error.retryAfterAt > (deadlines.get(key)?.retryAfterAt ?? Date.now())) {
      deadlines.set(key, new ApiError('HTTP 429', {
        path: error.path, status: 429, retryAfterAt: error.retryAfterAt, retryAfterSeconds: error.retryAfterSeconds,
      }));
    }
    if (retry.error === null || (error.retryAfterAt ?? 0) > (retry.error.retryAfterAt ?? 0)) {
      retry.error = error;
    }
  };

  return async (signal: AbortSignal): Promise<PointsSnapshot> => {
    for (const [member, error] of deadlines) {
      if ((error.retryAfterAt ?? 0) <= Date.now()) deadlines.delete(member);
    }
    const blocked = deadlines.get(key);
    if (blocked) throw blocked;
    retry.error = null;
    // A partial snapshot must never clear an earlier access denial.
    let readingHistorical = false;
    try {
      const [board, details] = await Promise.all([
        readPointsSource(readAccountLeaderboard(client, signal), recordLimit),
        hasDetail ? readPointsSource(readAccountPoints(client, memberId, signal), recordLimit) : null,
      ]);
      if (retry.error) throw retry.error;
      let historicalMember: HistoricalMemberSummary | null = null;
      let historicalRead = false;
      if ((needsHistoricalMember || denials.get(key)?.historical) && memberId && board.data?.historical_available === true) {
        readingHistorical = true;
        const hist = await readPointsSource(reads.accountHistoricalMember(client, memberId, signal), recordLimit);
        if (retry.error) throw retry.error;
        const summary = hist.data?.member_summary;
        if (summary && matchesMember(summary.member, memberId)) historicalMember = summary;
        historicalRead = summary === null || historicalMember !== null;
      }
      const denied = denials.get(key);
      if (!signal.aborted && board.data && (!hasDetail || details?.data)
        && (!denied?.detail || details?.data) && (!denied?.historical || historicalRead)) denials.delete(key);
      return { board, details: details?.data ?? null, historicalMember };
    } catch (error) {
      if (!signal.aborted && error instanceof ApiError && error.unauthorized) {
        const previous = denials.get(key);
        denials.set(key, {
          detail: hasDetail || Boolean(previous?.detail),
          historical: readingHistorical || Boolean(previous?.historical),
        });
      }
      throw error;
    }
  };
}

function matchesMember(value: unknown, memberId: string) {
  return typeof value === 'string' && value.toLowerCase() === memberId.toLowerCase();
}

export function findRankedMember(
  board: { members: CreditMember[] } | null | undefined,
  memberId: string | null | undefined,
) {
  if (!board || !Array.isArray(board.members) || !memberId) return null;
  const index = board.members.findIndex((entry) => matchesMember(entry?.member, memberId));
  return index < 0 ? null : { member: board.members[index], rank: index + 1 };
}

export function contributionBreakdown(
  row: CreditMember | undefined, details: AccountPointsDetails | null, includeHandoffCount = true,
) {
  const breakdown = details?.breakdown;
  const settled = Object.entries(sourceLabels).flatMap(([source, label]) => {
    const value = breakdown?.[source as PointSource];
    return isFiniteNumber(value) ? [{ source, label, value }] : [];
  });
  if (settled.length) return { unit: '积分', parts: settled };

  const parts = [
    { source: 'proof', label: sourceLabels.proof, value: row?.verified_leaves },
    { source: 'decomposition', label: sourceLabels.decomposition, value: row?.accepted_decompositions },
    ...(includeHandoffCount ? [{ source: 'handoff', label: sourceLabels.handoff, value: row?.assisted_handoffs }] : []),
  ].flatMap(({ source, label, value }) => isFiniteNumber(value) ? [{ source, label, value }] : []);
  if (!row || !isFiniteNumber(row.solve_score) || !isFiniteNumber(row.compute_score)) {
    return { unit: '次', parts };
  }
  return { unit: '积分', parts: [
    { source: 'proof', label: '求解池', value: row.solve_score },
    { source: 'compute', label: sourceLabels.compute, value: row.compute_score },
  ], counts: parts };
}

function dayUtc(timestamp: unknown) {
  if (!isFiniteNumber(timestamp) || timestamp <= 0) return null;
  const date = new Date(timestamp * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return dayUtc(Date.parse(value) / 1000) === value;
}

export function pointsTimeline(details: AccountPointsDetails | null, solved: WorkNodeRef[]) {
  const entries = (Array.isArray(details?.entries) ? details.entries : []).filter((entry) =>
    entry && typeof entry.source === 'string' && Object.hasOwn(sourceLabels, entry.source) && isFiniteNumber(entry.score)
    && typeof entry.task_id === 'string' && entry.task_id && typeof entry.node_id === 'string' && entry.node_id);
  const recent = entries.length
    ? entries.map((entry) => ({ ...entry, at: entry.settled_at, label: sourceLabels[entry.source] }))
    : solved.map((node) => ({ ...node, at: node.solved_at, label: '已解决', score: undefined }));
  const serverDays = (Array.isArray(details?.daily) ? details.daily : []).filter(
    (entry) => entry && validDay(entry.day) && isFiniteNumber(entry.score),
  );

  const buckets = new Map<string, number>();
  const record = (day: string, n: number) => buckets.set(day, (buckets.get(day) ?? 0) + n);
  if (serverDays.length) {
    for (const entry of serverDays) record(entry.day, entry.score);
  } else {
    for (const entry of recent) {
      const day = dayUtc(entry.at);
      if (day) record(day, entry.score ?? 1);
    }
  }

  return {
    chronological: recent.length > 0 && recent.every((entry) => dayUtc(entry.at) !== null),
    days: Array.from(buckets, ([day, score]) => ({ day, score })).sort((a, b) => a.day.localeCompare(b.day)).slice(-14),
    unit: serverDays.length || entries.length ? '入账积分' : '已解决节点数',
    recent: recent.sort((a, b) => (dayUtc(b.at) ? b.at! : 0) - (dayUtc(a.at) ? a.at! : 0)).slice(0, 8),
  };
}

export function leaseProgress(details: AccountPointsDetails | null) {
  const reported = details?.lease_quota;
  if (reported && Number.isInteger(reported.extra_leases) && reported.extra_leases >= 0
    && isFiniteNumber(reported.points_since_last) && reported.points_since_last >= 0
    && (reported.points_until_next === null
      || (isFiniteNumber(reported.points_until_next) && reported.points_until_next > 0))) {
    return reported;
  }
  return null;
}
