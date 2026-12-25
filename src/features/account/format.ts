/* Pure formatting, validation and presentation helpers for the Account page. */

import type { BadgeTone } from '@/components/ui';

const DASH = '—';

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Formats Unix seconds as a concise local date/time string without ever yielding "Invalid Date". */
export function formatTimestamp(unixSeconds: number | null | undefined): string {
  if (!isFiniteNumber(unixSeconds) || unixSeconds <= 0) return DASH;
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return DASH;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Formats integer or decimal scores cleanly; never renders NaN or undefined. */
export function formatScore(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return DASH;
  if (Number.isInteger(value)) return value.toLocaleString('zh-CN');
  return Number(value.toFixed(1)).toLocaleString('zh-CN');
}

/** Visual tone for member roles using the shared avocado palette. */
export function roleTone(role: string): BadgeTone {
  switch (role) {
    case 'admin':
      return 'flesh';
    case 'planner':
    case 'prover':
    case 'verifier':
    case 'trusted_verifier':
    case 'draft_verifier':
      return 'skin';
    default:
      return 'muted';
  }
}

/** Status badge copy and tone for Prover agent slots (unknown statuses render neutrally). */
export function agentStatusMeta(status: string): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'working':
      return { label: '工作中', tone: 'flesh' };
    case 'idle':
      return { label: '在线空闲', tone: 'skin' };
    case 'offline':
      return { label: '离线', tone: 'muted' };
    default:
      return { label: status || '未知', tone: 'muted' };
  }
}

/** Ensures a submitted secret is never echoed back in error output. */
export function sanitizeSecretError(message: string, secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed || trimmed.length < 4) return message;
  return message.split(trimmed).join('[已隐藏凭据]');
}
