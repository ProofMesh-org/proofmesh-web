/* Contributor profile domain helpers & Host-scoped local customization storage (#347 / #348).
 *
 * Privacy guarantees:
 * - Default visibility is private (`isPublic: false`).
 * - Missing numeric metrics stay `null` (rendered as "暂无数据", never coerced to 0).
 * - Public/exported view models strictly allowlist profile & contribution fields
 *   and never include tokens, devices, PATs, or private account data.
 */

import { apiBase } from '@/api/config';
import type {
  AccountPointsDetails,
  ContributorProfileAchievement,
  ContributorProfileSettings,
  CreditMember,
  GithubAccount,
  Leaderboard,
  PointSource,
  PublicContributorProfile,
  WorkNodeRef,
} from '@/api/types';

export const PROFILE_NO_DATA = '暂无数据';
export const MAX_DISPLAY_NAME_LENGTH = 40;
export const MAX_BIO_LENGTH = 160;
export const MAX_FEATURED_ACHIEVEMENTS = 6;

export interface ProfileCustomization {
  displayName: string;
  bio: string;
  isPublic: boolean;
  showRank: boolean;
  showTrend: boolean;
  featuredKeys: string[];
  updatedAt: number | null;
}

export interface ProfileAchievement {
  key: string;
  taskId: string;
  nodeId: string;
  taskTitle: string | null;
  source: string;
  sourceLabel: string;
  score: number | null;
  completedAt: number | null;
}

export interface ProfileDailyPoint {
  day: string;
  value: number;
}

export interface ProfileMetrics {
  totalScore: number | null;
  completedProofs: number | null;
  activeDays: number | null;
  rank: number | null;
  sharePct: number | null;
  boardLabel: string | null;
}

export interface ProfileViewData {
  memberId: string;
  githubLogin: string | null;
  displayName: string;
  bio: string;
  isPublic: boolean;
  showRank: boolean;
  showTrend: boolean;
  roles: string[];
  online?: boolean;
  updatedAt: number;
  metrics: ProfileMetrics;
  dailyUnit: string;
  daily: ProfileDailyPoint[];
  featured: ProfileAchievement[];
  achievements: ProfileAchievement[];
}

export interface TrendWindowSlice {
  days: Array<{ day: string; shortLabel: string; value: number; hasEntry: boolean }>;
  windowTotal: number | null;
  activeDays: number | null;
  peakValue: number | null;
  hasData: boolean;
}

const SOURCE_LABELS: Record<string, string> = {
  proof: '已验证叶子',
  decomposition: '采纳拆解',
  handoff: '协助交接',
  research: '研究台交付',
  compute: 'Verifier 算力分',
  solved: '已解决证明',
};

export function achievementKey(taskId: string, nodeId: string): string {
  return `${taskId}::${nodeId}`;
}

export function sourceLabelOf(source: string | null | undefined): string {
  if (!source) return SOURCE_LABELS.solved;
  return SOURCE_LABELS[source] ?? source;
}

export function defaultProfileCustomization(): ProfileCustomization {
  return {
    displayName: '',
    bio: '',
    isPublic: false,
    showRank: true,
    showTrend: true,
    featuredKeys: [],
    updatedAt: null,
  };
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function normalizeFeaturedKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item.includes('::')) continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_FEATURED_ACHIEVEMENTS) break;
  }
  return out;
}

export function profileStorageKey(memberId: string): string {
  const scope = apiBase() || (typeof location !== 'undefined' ? location.origin : 'proofmesh');
  return `proofmesh_profile_v1_${encodeURIComponent(scope)}_${encodeURIComponent(memberId.toLowerCase())}`;
}

export function readLocalProfile(memberId: string | null | undefined): ProfileCustomization {
  if (!memberId) return defaultProfileCustomization();
  try {
    const raw = localStorage.getItem(profileStorageKey(memberId));
    if (!raw) return defaultProfileCustomization();
    const parsed = JSON.parse(raw) as Partial<ProfileCustomization>;
    return {
      displayName: normalizeText(parsed.displayName, MAX_DISPLAY_NAME_LENGTH),
      bio: normalizeText(parsed.bio, MAX_BIO_LENGTH),
      isPublic: parsed.isPublic === true,
      showRank: parsed.showRank !== false,
      showTrend: parsed.showTrend !== false,
      featuredKeys: normalizeFeaturedKeys(parsed.featuredKeys),
      updatedAt: isFiniteNum(parsed.updatedAt) && parsed.updatedAt > 0 ? parsed.updatedAt : null,
    };
  } catch {
    return defaultProfileCustomization();
  }
}

export function writeLocalProfile(memberId: string, draft: ProfileCustomization): ProfileCustomization {
  const normalized: ProfileCustomization = {
    displayName: normalizeText(draft.displayName, MAX_DISPLAY_NAME_LENGTH),
    bio: normalizeText(draft.bio, MAX_BIO_LENGTH),
    isPublic: Boolean(draft.isPublic),
    showRank: Boolean(draft.showRank),
    showTrend: Boolean(draft.showTrend),
    featuredKeys: normalizeFeaturedKeys(draft.featuredKeys),
    updatedAt: isFiniteNum(draft.updatedAt) && draft.updatedAt > 0 ? draft.updatedAt : Math.floor(Date.now() / 1000),
  };
  try {
    localStorage.setItem(profileStorageKey(memberId), JSON.stringify(normalized));
  } catch {
    /* localStorage may be unavailable in private browsing */
  }
  return normalized;
}

export function customizationFromServer(settings: ContributorProfileSettings): ProfileCustomization {
  const featuredKeys = Array.isArray(settings.featured_nodes)
    ? normalizeFeaturedKeys(settings.featured_nodes.map((n) => achievementKey(n.task_id, n.node_id)))
    : [];
  return {
    displayName: normalizeText(settings.display_name, MAX_DISPLAY_NAME_LENGTH),
    bio: normalizeText(settings.bio, MAX_BIO_LENGTH),
    isPublic: settings.public === true,
    showRank: settings.show_rank !== false,
    showTrend: settings.show_trend !== false,
    featuredKeys,
    updatedAt: isFiniteNum(settings.updated_at) && settings.updated_at > 0 ? settings.updated_at : null,
  };
}

export function featuredNodesPayload(featuredKeys: string[]): Array<{ task_id: string; node_id: string }> {
  return normalizeFeaturedKeys(featuredKeys).flatMap((key) => {
    const idx = key.indexOf('::');
    if (idx <= 0 || idx >= key.length - 2) return [];
    return [{ task_id: key.slice(0, idx), node_id: key.slice(idx + 2) }];
  });
}

function dayKeyUtc(unixSeconds: number): string | null {
  if (!isFiniteNum(unixSeconds) || unixSeconds <= 0) return null;
  const date = new Date(unixSeconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function isValidDayKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function buildAchievementsFromSources(
  entries: AccountPointsDetails['entries'] | undefined,
  solved: WorkNodeRef[] | undefined,
): ProfileAchievement[] {
  const map = new Map<string, ProfileAchievement>();

  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (!entry || typeof entry.task_id !== 'string' || !entry.task_id || typeof entry.node_id !== 'string' || !entry.node_id) {
        continue;
      }
      const key = achievementKey(entry.task_id, entry.node_id);
      const source = typeof entry.source === 'string' && entry.source ? entry.source : 'proof';
      const existing = map.get(key);
      const score = isFiniteNum(entry.score) ? entry.score : null;
      const completedAt = isFiniteNum(entry.settled_at) && entry.settled_at > 0 ? entry.settled_at : null;
      if (!existing) {
        map.set(key, {
          key,
          taskId: entry.task_id,
          nodeId: entry.node_id,
          taskTitle: null,
          source,
          sourceLabel: sourceLabelOf(source as PointSource),
          score,
          completedAt,
        });
      } else {
        if (score !== null) {
          existing.score = existing.score === null ? score : Number((existing.score + score).toFixed(2));
        }
        if (completedAt !== null && (existing.completedAt === null || completedAt > existing.completedAt)) {
          existing.completedAt = completedAt;
        }
      }
    }
  }

  if (Array.isArray(solved)) {
    for (const node of solved) {
      if (!node || typeof node.task_id !== 'string' || !node.task_id || typeof node.node_id !== 'string' || !node.node_id) {
        continue;
      }
      const key = achievementKey(node.task_id, node.node_id);
      const completedAt = isFiniteNum(node.solved_at) && node.solved_at > 0 ? node.solved_at : null;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          key,
          taskId: node.task_id,
          nodeId: node.node_id,
          taskTitle: null,
          source: 'solved',
          sourceLabel: sourceLabelOf('solved'),
          score: null,
          completedAt,
        });
      } else if (existing.completedAt === null && completedAt !== null) {
        existing.completedAt = completedAt;
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
}

export function buildDailySeries(
  serverDaily: Array<{ day: string; score: number }> | undefined,
  achievements: ProfileAchievement[],
): { daily: ProfileDailyPoint[]; unit: string } {
  const buckets = new Map<string, number>();

  const validServer = Array.isArray(serverDaily)
    ? serverDaily.filter((item) => item && isValidDayKey(item.day) && isFiniteNum(item.score))
    : [];

  if (validServer.length > 0) {
    for (const item of validServer) {
      buckets.set(item.day, Number(((buckets.get(item.day) ?? 0) + item.score).toFixed(2)));
    }
    return {
      daily: Array.from(buckets, ([day, value]) => ({ day, value })).sort((a, b) => a.day.localeCompare(b.day)),
      unit: '积分',
    };
  }

  const hasScoreEntries = achievements.some((item) => item.score !== null && item.completedAt !== null);
  for (const item of achievements) {
    if (item.completedAt === null) continue;
    const day = dayKeyUtc(item.completedAt);
    if (!day) continue;
    const increment = hasScoreEntries ? (item.score ?? 0) : 1;
    buckets.set(day, Number(((buckets.get(day) ?? 0) + increment).toFixed(2)));
  }

  return {
    daily: Array.from(buckets, ([day, value]) => ({ day, value })).sort((a, b) => a.day.localeCompare(b.day)),
    unit: hasScoreEntries ? '积分' : '证明数',
  };
}

export function sliceTrendWindow(
  series: ProfileDailyPoint[],
  windowDays: 7 | 30,
  nowMs = Date.now(),
): TrendWindowSlice {
  const byDay = new Map<string, number>();
  for (const point of series) {
    if (isValidDayKey(point.day) && isFiniteNum(point.value)) {
      byDay.set(point.day, Number(((byDay.get(point.day) ?? 0) + point.value).toFixed(2)));
    }
  }

  const hasData = byDay.size > 0;
  // Anchor the window to today UTC (or the latest recorded day if ahead).
  const todayUtc = new Date(nowMs);
  const anchor = Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), todayUtc.getUTCDate());
  const dayMs = 86_400_000;

  const days: TrendWindowSlice['days'] = [];
  let total = 0;
  let activeDays = 0;
  let peak = 0;

  for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
    const dt = new Date(anchor - offset * dayMs);
    const key = dt.toISOString().slice(0, 10);
    const shortLabel = `${dt.getUTCMonth() + 1}/${dt.getUTCDate()}`;
    const hasEntry = byDay.has(key);
    const value = byDay.get(key) ?? 0;
    if (hasEntry && value > 0) {
      activeDays += 1;
      total += value;
      if (value > peak) peak = value;
    }
    days.push({ day: key, shortLabel, value, hasEntry });
  }

  return {
    days,
    windowTotal: hasData ? Number(total.toFixed(2)) : null,
    activeDays: hasData ? activeDays : null,
    peakValue: hasData ? Number(peak.toFixed(2)) : null,
    hasData,
  };
}

function findMemberInBoard(
  board: Leaderboard | null | undefined,
  memberId: string,
): { row: CreditMember; rank: number } | null {
  if (!board || !Array.isArray(board.members)) return null;
  const idx = board.members.findIndex((item) => item?.member?.toLowerCase() === memberId.toLowerCase());
  if (idx < 0) return null;
  return { row: board.members[idx], rank: idx + 1 };
}

export function buildOwnerProfileView({
  memberId,
  githubLogin,
  roles,
  customization,
  account,
  board,
  points,
  nowSeconds = Math.floor(Date.now() / 1000),
}: {
  memberId: string;
  githubLogin: string | null;
  roles: string[];
  customization: ProfileCustomization;
  account: GithubAccount | null;
  board: Leaderboard | null;
  points: AccountPointsDetails | null;
  nowSeconds?: number;
}): ProfileViewData {
  const ranked = findMemberInBoard(board, memberId);
  const achievements = buildAchievementsFromSources(points?.entries, account?.work?.solved?.nodes);
  const { daily, unit } = buildDailySeries(points?.daily, achievements);

  const featuredSet = new Set(customization.featuredKeys);
  const featured = featuredSet.size > 0
    ? achievements.filter((item) => featuredSet.has(item.key))
    : [];

  const totalScore = ranked && isFiniteNum(ranked.row.total_score)
    ? ranked.row.total_score
    : isFiniteNum(account?.credits?.internal?.score)
      ? account.credits.internal.score
      : null;

  // Only use authoritative solved/verified proof totals; never coerce partial
  // or cross-type ledger entries (e.g. decomposition/handoff) into a proof count.
  const completedProofs = isFiniteNum(account?.work?.solved?.total) && account.work.solved.total >= 0
    ? account.work.solved.total
    : ranked && isFiniteNum(ranked.row.verified_leaves) && ranked.row.verified_leaves >= 0
      ? ranked.row.verified_leaves
      : null;

  const activeDays = daily.length > 0
    ? daily.filter((d) => d.value > 0).length
    : null;

  const rank = ranked
    ? ranked.rank
    : isFiniteNum(account?.credits?.internal?.rank)
      ? account.credits.internal.rank
      : null;

  const sharePct = ranked && isFiniteNum(ranked.row.share_pct)
    ? ranked.row.share_pct
    : isFiniteNum(account?.credits?.internal?.share_pct)
      ? account.credits.internal.share_pct
      : null;

  const boardLabel = board
    ? board.historical_available === true || board.scoring_source === 'proofmesh-points'
      ? 'S1 动态积分榜'
      : '全站贡献榜'
    : null;

  return {
    memberId,
    githubLogin,
    displayName: customization.displayName || githubLogin || memberId,
    bio: customization.bio,
    isPublic: customization.isPublic,
    showRank: customization.showRank,
    showTrend: customization.showTrend,
    roles: [...roles],
    online: ranked?.row.online,
    updatedAt: nowSeconds,
    metrics: {
      totalScore,
      completedProofs,
      activeDays,
      rank,
      sharePct,
      boardLabel,
    },
    dailyUnit: unit,
    daily,
    featured,
    achievements,
  };
}

function mapServerAchievement(item: ContributorProfileAchievement): ProfileAchievement | null {
  if (!item || typeof item.task_id !== 'string' || !item.task_id || typeof item.node_id !== 'string' || !item.node_id) {
    return null;
  }
  const source = typeof item.source === 'string' && item.source ? item.source : 'solved';
  return {
    key: achievementKey(item.task_id, item.node_id),
    taskId: item.task_id,
    nodeId: item.node_id,
    taskTitle: typeof item.task_title === 'string' && item.task_title.trim() ? item.task_title.trim() : null,
    source,
    sourceLabel: sourceLabelOf(source),
    score: isFiniteNum(item.score) ? item.score : null,
    completedAt: isFiniteNum(item.completed_at) && item.completed_at > 0 ? item.completed_at : null,
  };
}

export function buildPublicProfileView(
  payload: PublicContributorProfile,
  nowSeconds = Math.floor(Date.now() / 1000),
): ProfileViewData {
  const achievements = (payload.recent_achievements ?? [])
    .map(mapServerAchievement)
    .filter((item): item is ProfileAchievement => item !== null);
  const featured = (payload.featured ?? [])
    .map(mapServerAchievement)
    .filter((item): item is ProfileAchievement => item !== null);
  const { daily, unit } = buildDailySeries(payload.daily, achievements);

  const metrics = payload.metrics ?? null;
  const activeDays = isFiniteNum(metrics?.active_days)
    ? metrics.active_days
    : daily.length > 0
      ? daily.filter((d) => d.value > 0).length
      : null;

  return {
    memberId: payload.member_id,
    githubLogin: typeof payload.github_login === 'string' && payload.github_login.trim() ? payload.github_login.trim() : null,
    displayName: normalizeText(payload.display_name, MAX_DISPLAY_NAME_LENGTH) || payload.member_id,
    bio: normalizeText(payload.bio, MAX_BIO_LENGTH),
    isPublic: payload.public === true,
    showRank: isFiniteNum(metrics?.rank),
    showTrend: daily.length > 0,
    roles: Array.isArray(payload.roles) ? payload.roles.filter((r): r is string => typeof r === 'string') : [],
    online: typeof payload.online === 'boolean' ? payload.online : undefined,
    updatedAt: isFiniteNum(payload.updated_at) && payload.updated_at > 0 ? payload.updated_at : nowSeconds,
    metrics: {
      totalScore: isFiniteNum(metrics?.total_score) ? metrics.total_score : null,
      completedProofs: isFiniteNum(metrics?.completed_proofs) ? metrics.completed_proofs : null,
      activeDays,
      rank: isFiniteNum(metrics?.rank) ? metrics.rank : null,
      sharePct: isFiniteNum(metrics?.share_pct) ? metrics.share_pct : null,
      boardLabel: typeof metrics?.board_label === 'string' && metrics.board_label.trim() ? metrics.board_label.trim() : null,
    },
    dailyUnit: unit,
    daily,
    featured,
    achievements,
  };
}

/** Strips visitor-hidden sections (e.g. rank or trend when owner hid them). */
export function applyVisitorVisibility(view: ProfileViewData): ProfileViewData {
  return {
    ...view,
    metrics: view.showRank
      ? view.metrics
      : { ...view.metrics, rank: null, sharePct: null, boardLabel: null },
    daily: view.showTrend ? view.daily : [],
  };
}
