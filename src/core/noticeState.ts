import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { apiBase } from '@/api/config';
import { basePath } from './base';
import { noticeKey, opaquePartition, stableNoticeId, type NoticeReference } from './noticeIds';

export const READ_NOTICES_STORAGE_KEY = 'proofmesh_read_notices_v2';
export const DISMISSED_NOTICES_STORAGE_KEY = 'proofmesh_dismissed_notices_v3';
const NOTICE_STATE_EVENT = 'proofmesh:notice-state-change';
type Kind = 'read' | 'dismissed';

export interface NoticeReadState {
  read: string[];
  dismissed: string[];
}

export interface NoticeReader {
  key: string;
  persist: boolean;
}

const empty: NoticeReadState = { read: [], dismissed: [] };
const memory = new Map<string, Set<string>>();

export function anonymousNoticeReader(): NoticeReader {
  return { key: 'guest:' + encodeURIComponent(JSON.stringify([apiBase(), basePath()])), persist: true };
}

/** A Host credential has no attributable member. Its read state, and the
 * fallback when a browser lacks Web Crypto, expire with the verified scope. */
export function useNoticeReader(source: string | null, anonymous: boolean, named: boolean): NoticeReader | null {
  const [resolved, setResolved] = useState<{ source: string; reader: NoticeReader }>();
  useEffect(() => {
    if (source === null || anonymous) return;
    let active = true;
    const derive = async () => {
      const id = named ? await opaquePartition(source) : null;
      if (!active) return;
      const key = id ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      setResolved({ source, reader: { key, persist: id !== null } });
    };
    void derive();
    return () => { active = false; };
  }, [source, named, anonymous]);
  if (source === null) return null;
  if (anonymous) return anonymousNoticeReader();
  return resolved?.source === source ? resolved.reader : null;
}

function storageKey(kind: Kind, reader: NoticeReader): string {
  const prefix = kind === 'read' ? READ_NOTICES_STORAGE_KEY : DISMISSED_NOTICES_STORAGE_KEY;
  return prefix + ':' + reader.key;
}

function validIdKey(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('id:')
    && stableNoticeId({ id: value.slice(3), body: '' }) !== undefined;
}

// The previous keys carried no reader information. Reusing even a valid id
// could transfer a member's history to a different person on a shared device.
// Scrub old body entries, keeping valid ids intact for older clients.
function scrubLegacyState() {
  for (const key of ['proofmesh_read_notices_v1', 'proofmesh_dismissed_notices_v2', 'proofmesh_dismissed_notices']) {
    try {
      const storage = key === 'proofmesh_dismissed_notices' ? window.sessionStorage : window.localStorage;
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? '[]');
      if (!Array.isArray(parsed)) continue;
      const ids = parsed.filter(validIdKey);
      if (ids.length !== parsed.length) storage.setItem(key, JSON.stringify(ids));
    } catch {
      // Blocked storage and invalid legacy records are never used as a fallback.
    }
  }
}

function readStoredKeys(kind: Kind, reader: NoticeReader): string[] {
  const key = storageKey(kind, reader);
  const local = memory.get(key) ?? [];
  if (!reader.persist) return [...local];
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
    return [...new Set([...(Array.isArray(parsed) ? parsed.filter(validIdKey) : []), ...local])];
  } catch {
    return [...local];
  }
}

export function readNoticeState(reader = anonymousNoticeReader()): NoticeReadState {
  return { read: readStoredKeys('read', reader), dismissed: readStoredKeys('dismissed', reader) };
}

function persistKey(kind: Kind, reader: NoticeReader, value: string) {
  const key = storageKey(kind, reader);
  if (reader.persist && validIdKey(value)) {
    try {
      const next = new Set(readStoredKeys(kind, reader).filter(validIdKey));
      next.add(value);
      window.localStorage.setItem(key, JSON.stringify([...next]));
      memory.get(key)?.delete(value);
      return;
    } catch {
      // This reader can still dismiss a notice when writes fail or quota is full.
    }
  }
  const local = memory.get(key) ?? new Set<string>();
  local.add(value);
  memory.set(key, local);
}

export const NoticeReaderContext = createContext<NoticeReader | null | undefined>(undefined);

/** Both storage events and in-tab changes re-read the current partition only.
 * A changed reader synchronously hides the previous state before effects run. */
export function useNoticeState() {
  const provided = useContext(NoticeReaderContext);
  const reader = provided === undefined ? anonymousNoticeReader() : provided;
  const key = reader?.key;
  const persist = reader?.persist;
  const [snapshot, setSnapshot] = useState(() => ({ key, state: reader ? readNoticeState(reader) : empty }));
  useEffect(scrubLegacyState, []);
  useEffect(() => {
    if (key === undefined || persist === undefined) return;
    const current = { key, persist };
    const sync = () => setSnapshot({ key, state: readNoticeState(current) });
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === storageKey('read', current) || event.key === storageKey('dismissed', current)) sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(NOTICE_STATE_EVENT, sync);
    sync();
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(NOTICE_STATE_EVENT, sync);
    };
  }, [key, persist]);

  const markRead = useCallback((notice: NoticeReference) => {
    if (key === undefined || persist === undefined) return;
    const current = { key, persist };
    const value = noticeKey(notice);
    if (readStoredKeys('read', current).includes(value)) return;
    persistKey('read', current, value);
    window.dispatchEvent(new Event(NOTICE_STATE_EVENT));
  }, [key, persist]);
  const dismiss = useCallback((notice: NoticeReference) => {
    if (key === undefined || persist === undefined) return;
    const current = { key, persist };
    const value = noticeKey(notice);
    persistKey('read', current, value);
    persistKey('dismissed', current, value);
    window.dispatchEvent(new Event(NOTICE_STATE_EVENT));
  }, [key, persist]);
  const state = snapshot.key === key ? snapshot.state : reader ? readNoticeState(reader) : empty;
  return useMemo(() => ({ ...state, markRead, dismiss }), [state, markRead, dismiss]);
}
