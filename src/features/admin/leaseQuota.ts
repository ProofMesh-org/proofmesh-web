import type { RuntimeSettingValue } from '@/api/types';

export const QUOTA_KEY = 'active_lease_quota';

export interface LeaseQuota {
  coefficient: number;
  base: number;
  cap: number;
}

export interface QuotaSetting extends RuntimeSettingValue {
  value: LeaseQuota;
  startup: LeaseQuota;
  version: number;
}

export type QuotaDraft = Record<keyof LeaseQuota, string>;

export function toDraft({ coefficient, base, cap }: LeaseQuota): QuotaDraft {
  return { coefficient: String(coefficient), base: String(base), cap: String(cap) };
}

export function sameQuota(a: LeaseQuota, b: LeaseQuota) {
  return a.coefficient === b.coefficient && a.base === b.base && a.cap === b.cap;
}

// Parse decimal input before converting it to a JSON number. Binary floating
// point followed by floor would incorrectly turn 100 × 0.29 into 28.
function scaled(raw: string, places: number, max: number) {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) || Number(raw) > max) return null;
  const [integer, fraction = ''] = raw.split('.');
  if (fraction.length > places) return null;
  return BigInt(integer + fraction.padEnd(places, '0'));
}

function validCount(raw: string) {
  return /^\d+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 1_000_000;
}

export function previewQuota(draft: QuotaDraft, sample: string) {
  const millionths = scaled(draft.coefficient, 6, 1_000_000);
  const cents = scaled(sample, 2, 1_000_000_000_000);
  const errors = {
    coefficient: millionths === null ? '积分系数须为 0 至 1000000，最多 6 位小数。' : '',
    base: validCount(draft.base) ? '' : '基础名额须为 1 至 1000000 的整数。',
    cap: validCount(draft.cap) ? '' : '封顶名额须为 1 至 1000000 的整数。',
    sample: cents === null ? '示例积分须为 0 至 1000000000000，最多 2 位小数。' : '',
  };
  if (millionths === null || cents === null || errors.base || errors.cap) return { errors, result: null };
  const value = { coefficient: Number(draft.coefficient), base: Number(draft.base), cap: Number(draft.cap) };
  const uncapped = cents * millionths / 100_000_000n + BigInt(value.base);
  const limit = uncapped < BigInt(value.cap) ? Number(uncapped) : value.cap;
  return { errors, result: { value, uncapped, limit } };
}

function isQuota(value: unknown): value is LeaseQuota {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false;
  const quota = value as LeaseQuota;
  return typeof quota.coefficient === 'number' && typeof quota.base === 'number' && typeof quota.cap === 'number'
    && previewQuota(toDraft(quota), '0').result !== null;
}

export function isQuotaSetting(entry: unknown): entry is QuotaSetting {
  if (!entry || typeof entry !== 'object') return false;
  const item = entry as RuntimeSettingValue;
  return typeof item.version === 'number' && Number.isSafeInteger(item.version) && item.version >= 0
    && typeof item.overridden === 'boolean' && isQuota(item.value) && isQuota(item.startup)
    && (item.overridden ? item.version > 0 : sameQuota(item.value, item.startup));
}
