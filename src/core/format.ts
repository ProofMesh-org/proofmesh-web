/* Pure formatting helpers.
 *
 * Everything the console prints goes through these so numbers, clocks and
 * durations stay consistent across the four views (mirrors the Engine's
 * tabular-nums Metro look).
 */

export const EMPTY = '—';

export function formatInteger(value: unknown): string {
  if (value === null || value === undefined || value === '') return EMPTY;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return EMPTY;
  return Math.round(n).toLocaleString('en-US');
}

export function formatNumber(value: unknown, digits = 1): string {
  if (value === null || value === undefined || value === '') return EMPTY;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return EMPTY;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

const TOKEN_UNITS: ReadonlyArray<{ value: number; suffix: string }> = [
  { value: 1e12, suffix: 'T' },
  { value: 1e9, suffix: 'B' },
  { value: 1e6, suffix: 'M' },
  { value: 1e3, suffix: 'K' },
];

/**
 * Token counters → compact unit label ("999", "1.2K", "176K", "2.3M", "1.5B", "1.2T").
 *
 * The live board shows self-reported token usage in KPI tiles; raw integers overflow
 * the tile on mobile, so large values render with one decimal and drop a trailing
 * ".0" (176,000 → "176K", 257,300 → "257.3K").
 */
export function formatCompactTokens(value: unknown): string {
  if (value === null || value === undefined || value === '') return EMPTY;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return EMPTY;
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs < 1000) return `${sign}${Math.round(abs).toLocaleString('en-US')}`;

  let unitIndex = TOKEN_UNITS.findIndex((unit) => abs >= unit.value);
  if (unitIndex < 0) unitIndex = TOKEN_UNITS.length - 1;
  let scaled = abs / TOKEN_UNITS[unitIndex].value;
  // Rounding can promote 999_999 to "1000K"; move it to the next unit instead.
  if (Number(scaled.toFixed(1)) >= 1000 && unitIndex > 0) {
    unitIndex -= 1;
    scaled = abs / TOKEN_UNITS[unitIndex].value;
  }
  const fixed = scaled.toFixed(1);
  const compact = fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed;
  return `${sign}${compact}${TOKEN_UNITS[unitIndex].suffix}`;
}

export function formatPercent(value: unknown, digits = 0): string {
  if (value === null || value === undefined || value === '') return EMPTY;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return EMPTY;
  return `${(n * 100).toFixed(digits)}%`;
}

export function pad2(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, '0');
}

/** Seconds → "HH:MM:SS"; used for host uptime / run duration. */
export function formatClock(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00:00';
  const s = Math.floor(totalSeconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const body = `${pad2(hours)}:${pad2(minutes)}:${pad2(s % 60)}`;
  return days > 0 ? `${days}d ${body}` : body;
}

/** Seconds → compact "3 小时 12 分" style label. */
export function formatAge(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return EMPTY;
  const s = Math.floor(totalSeconds);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时 ${m % 60} 分`;
  const d = Math.floor(h / 24);
  return `${d} 天 ${h % 24} 小时`;
}

/** Milliseconds → "820 ms" / "1,200 ms". */
export function formatMillis(value: unknown): string {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return EMPTY;
  return `${Math.round(n).toLocaleString('en-US')} ms`;
}

export function formatMegabytes(value: unknown): string {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return EMPTY;
  return `${formatNumber(n, 1)} MB`;
}

const BYTE_UNITS: ReadonlyArray<string> = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

/**
 * Bytes → binary unit label ("512 B", "1.5 KiB", "15.6 GiB").
 *
 * Hardware totals arrive as raw byte counts (HW-1); the node detail reads them as
 * GiB/TiB so a 32 GiB machine does not print as 34359738368. Negative and
 * non-finite inputs stay "—" like every other formatter here.
 */
export function formatBytes(value: unknown, digits = 1): string {
  if (value === null || value === undefined || value === '') return EMPTY;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return EMPTY;
  let unitIndex = 0;
  let scaled = n;
  while (scaled >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    scaled /= 1024;
    unitIndex += 1;
  }
  // Rounding can print 1023.96 KiB as "1,024 KiB"; promote to the next unit
  // instead, the same way formatCompactTokens promotes "1000K" to "1M".
  while (Number(scaled.toFixed(digits)) >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    scaled /= 1024;
    unitIndex += 1;
  }
  return `${formatNumber(scaled, digits)} ${BYTE_UNITS[unitIndex]}`;
}

/** Unix seconds (Host convention) → local locale string. */
export function formatTimestamp(seconds: unknown): string {
  const n = typeof seconds === 'number' ? seconds : Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return EMPTY;
  return new Date(n * 1000).toLocaleString('zh-CN', { hour12: false });
}

/** Unix seconds → "YYYY-MM-DD HH:mm" (stable, no locale surprises). */
export function formatCompactTimestamp(seconds: unknown): string {
  const n = typeof seconds === 'number' ? seconds : Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return EMPTY;
  const date = new Date(n * 1000);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

/** `<input type="datetime-local">` value for a unix-seconds timestamp. */
export function toDateTimeLocal(seconds: number): string {
  const date = new Date(seconds * 1000);
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function fromDateTimeLocal(value: string): number {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms / 1000 : 0;
}

/** UTF-8 byte length, used for the 4096/2048-byte body limits. */
export function utf8Bytes(text: string): number {
  if (typeof TextEncoder === 'undefined') return text.length;
  return new TextEncoder().encode(text).length;
}

export function truncate(text: string, max = 80): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

export function splitModuleName(name: string): { prefix: string; tail: string } {
  const cut = name.lastIndexOf('.') + 1;
  return { prefix: name.slice(0, cut), tail: name.slice(cut) };
}

/** "ok" | "warn" tone helper for CSS class suffixes. */
export function toneFor(ok: boolean, warn = false): 'ok' | 'warn' | 'bad' {
  if (!ok) return 'bad';
  return warn ? 'warn' : 'ok';
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function coerceNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}
