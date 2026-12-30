/* Number and duration formatting (zh-CN).
 * A missing metric is never indistinguishable from a real zero: null/undefined
 * and non-finite values read "未上报", while a dash is reserved for a value
 * that is structurally not applicable. */

const DASH = '—';
export const NOT_REPORTED = '未上报';

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatInteger(value: number | null | undefined): string {
  return isNumber(value) ? Math.round(value).toLocaleString('zh-CN') : NOT_REPORTED;
}

/** 12,345 → "1.2 万", 259,053,267 → "2.59 亿". */
export function formatCompact(value: number | null | undefined): string {
  if (!isNumber(value)) return NOT_REPORTED;
  const abs = Math.abs(value);
  if (abs >= 1e8) return `${trim(value / 1e8, 2)} 亿`;
  if (abs >= 1e4) return `${trim(value / 1e4, 1)} 万`;
  return formatInteger(value);
}

export function formatPercent(value: number | null | undefined): string {
  return isNumber(value) ? `${trim(value, 1)}%` : NOT_REPORTED;
}

/** "12,952 / 26,557 次" for verification run counters; missing a side drops the unit. */
export function formatRunsHint(passed: number | null | undefined, total: number | null | undefined): string {
  const left = formatInteger(passed);
  const right = formatInteger(total);
  if (left === NOT_REPORTED || right === NOT_REPORTED) return NOT_REPORTED;
  return `${left} / ${right} 次`;
}

/** Seconds → "45 秒" / "12 分" / "6.1 小时" / "3.6 天" (one unit, fits a stat tile). */
export function formatDuration(seconds: number | null | undefined): string {
  if (!isNumber(seconds)) return NOT_REPORTED;
  if (seconds < 0) return DASH;
  if (seconds < 60) return `${Math.floor(seconds)} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分`;
  if (seconds < 48 * 3600) return `${trim(seconds / 3600, 1)} 小时`;
  return `${trim(seconds / 86400, 1)} 天`;
}

/** Milliseconds → "480 ms" / "7.4 s" / "2.3 min". */
export function formatMillis(value: number | null | undefined): string {
  if (!isNumber(value)) return NOT_REPORTED;
  if (value < 0) return DASH;
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${trim(value / 1000, 1)} s`;
  return `${trim(value / 60_000, 1)} min`;
}

/** Unix seconds → "HH:MM:SS" in local time. */
export function formatClock(unixSeconds: number | null | undefined, withOffset = false): string {
  if (!isNumber(unixSeconds)) return DASH;
  return new Date(unixSeconds * 1000).toLocaleTimeString('zh-CN', {
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: withOffset ? 'shortOffset' : undefined,
  });
}

/** Unix seconds → "YYYY-MM-DD HH:MM" in local time (the admin notice table's stamp). */
export function formatDateTime(unixSeconds: number | null | undefined): string {
  if (!isNumber(unixSeconds) || unixSeconds <= 0) return DASH;
  const date = new Date(unixSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const SOLVABILITY_TAG_LABELS: Record<string, string> = {
  no_open_nodes: '无开放节点',
  ready: '就绪正常',
  solvable: '可解',
  not_solvable: '暂不可解',
  'not-solvable': '暂不可解',
  imports_ready: '导入就绪',
  imports_unavailable: '导入不可用',
  missing_imports: '缺少导入模块',
  missing_modules: '缺少依赖模块',
  signature_index_ready: '签名索引就绪',
  signature_index_unavailable: '签名索引不可用',
  missing_signature_index: '缺少签名索引',
  environment_ready: '验证环境就绪',
  environment_unavailable: '验证环境不可用',
  dependencies_ready: '前置依赖就绪',
  dependencies_waiting: '等待前置依赖',
  dependencies_unready: '前置依赖未就绪',
};

/** A finished task with no open leaves does not indicate an environment failure. */
export function formatSolvabilityTag(tag: string): string {
  return SOLVABILITY_TAG_LABELS[tag] ?? tag;
}

/** Condenses long multi-line text into a concise preview with truncation signal. */
export function summarizeText(
  raw: string,
  maxChars = 140,
  maxLines = 3,
): { summary: string; truncated: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { summary: '', truncated: false };
  const lines = trimmed.split(/\r?\n/);
  const visibleLines = lines.slice(0, maxLines);
  const joined = visibleLines.join('\n').trimEnd();
  if (lines.length <= maxLines && joined.length <= maxChars) {
    return { summary: trimmed, truncated: false };
  }
  const clipped = joined.length > maxChars ? `${joined.slice(0, maxChars).trimEnd()}…` : `${joined}…`;
  return { summary: clipped, truncated: true };
}

function trim(value: number, digits: number): string {
  return Number(value.toFixed(digits)).toString();
}
