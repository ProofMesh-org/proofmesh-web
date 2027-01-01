import type { SiteNotice } from '@/api/types';
import { withBase } from './base';

export type NoticeReference = Pick<SiteNotice, 'id' | 'body'>;

// Only server identifiers belong in shareable links and persistent read state.
// The old body- prefix and our document-local ~ prefix are reserved.
export function stableNoticeId(notice: NoticeReference): string | undefined {
  const { id } = notice;
  if (typeof id === 'number') return Number.isSafeInteger(id) && id >= 0 ? String(id) : undefined;
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(id)
    && !id.startsWith('body-') && id !== notice.body ? id : undefined;
}

function localId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return '~' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Weak keys let a withdrawn feed, including any private text, be collected.
const temporaryIds = new WeakMap<NoticeReference, string>();

export function noticeDetailId(notice: NoticeReference): string {
  const id = stableNoticeId(notice) ?? temporaryIds.get(notice);
  if (id) return id;
  const temporary = localId();
  temporaryIds.set(notice, temporary);
  return temporary;
}

export function noticeKey(notice: NoticeReference): string {
  const id = noticeDetailId(notice);
  return id.startsWith('~') ? `local:${id}` : `id:${id}`;
}

export function noticePath(notice: NoticeReference): string {
  return `/notices/${encodeURIComponent(noticeDetailId(notice))}`;
}

/** Opaque local partitions for verified readers. On insecure HTTP deployments
 * without SubtleCrypto, read state stays in this document. */
export async function opaquePartition(value: string): Promise<string | null> {
  try {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

let legacy: { path: string; id: string; digest: Promise<string | null> } | undefined;

/** Strip old body links before the router, page imports or feed reads run.
 * Keep only a one-shot digest for matching against the first authorized feed.
 * No router state, old query or fragment carries forward from this URL. */
export function sanitizeLegacyNoticeLocation() {
  const index = withBase('/notices');
  const path = window.location.pathname;
  if (!path.startsWith(index + '/')) return;
  const segment = path.slice(index.length + 1);
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    window.history.replaceState(null, '', index);
    return;
  }
  if (!decoded.startsWith('body-')) return;
  const id = localId();
  const target = index + '/' + id;
  const body = decoded.slice('body-'.length);
  legacy = body && crypto.subtle ? { path: target, id, digest: opaquePartition(body) } : undefined;
  window.history.replaceState(null, '', legacy ? target : index);
}

/** Keep a local link alive across polling only while the same visible row is
 * present in this reader's last successful response. Never reuse by position. */
export async function attachLocalNoticeIds(
  notices: SiteNotice[], previous: SiteNotice[] | undefined, signal: AbortSignal,
): Promise<void> {
  const pending = legacy;
  const available = Array.isArray(previous)
    ? previous.filter(item => item && !stableNoticeId(item)) : [];
  const temporary = notices.filter(item => typeof item?.body === 'string' && !stableNoticeId(item));
  for (const item of temporary) {
    const index = available.findIndex(old => old.body === item.body && old.created_at === item.created_at);
    if (index >= 0) temporaryIds.set(item, noticeDetailId(available.splice(index, 1)[0]));
  }
  if (!pending || pending.path !== window.location.pathname) return;
  const target = await pending.digest;
  const candidates = target ? await Promise.all(temporary.map(item => opaquePartition(item.body))) : [];
  if (signal.aborted || pending !== legacy || pending.path !== window.location.pathname) return;
  legacy = undefined;
  const index = candidates.indexOf(target);
  if (index >= 0 && index === candidates.lastIndexOf(target)) temporaryIds.set(temporary[index], pending.id);
}
