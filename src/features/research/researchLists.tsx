import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSession, type SessionValue } from '@/core/session';
import { researchReaderKey, validProjectResourceId } from './projectAccess';

const listKinds = ['项目', '工单', '交付', '可认领工作', '待复核交付'] as const;
type ListKind = typeof listKinds[number];
type Position = { history: string[]; text: string; row?: string; top?: number };
type ReaderLists = { reader: string; pages: Map<string, Position> };
// Keep filters, private cursors and scroll positions in this tab only. Links
// carry the originating history key, never a member ID or a search string.
const lists = new WeakMap<SessionValue['client'], ReaderLists>();

export function useResearchOrigin() {
  const { state, key } = useLocation();
  const researchEntry = typeof state?.researchEntry === 'string' ? state.researchEntry : key;
  return useMemo(() => ({ researchEntry }), [researchEntry]);
}

function useReaderLists() {
  const session = useSession();
  const reader = researchReaderKey(session);
  let current = lists.get(session.client);
  if (current?.reader !== reader) {
    current = { reader, pages: new Map() };
    lists.set(session.client, current);
  }
  return current.pages;
}

function pageKey(entry: string, projectId: string, kind: ListKind) {
  return JSON.stringify([entry, projectId, kind]);
}

export function useResearchBackLabel(projectId: string) {
  const pages = useReaderLists();
  const { researchEntry } = useResearchOrigin();
  for (const kind of listKinds) {
    const page = pages.get(pageKey(researchEntry, projectId, kind));
    if (page?.row) return kind + ' · 第 ' + (page.history.length + 1) + ' 页';
  }
  return null;
}

export function useForgetResearchLists(denied: boolean) {
  const pages = useReaderLists();
  useEffect(() => {
    if (denied) pages.clear();
  }, [denied, pages]);
}

export function useResearchList(kind: ListKind, projectId = '') {
  const pages = useReaderLists();
  const state = useResearchOrigin();
  const key = pageKey(state.researchEntry, projectId, kind);
  const [position, setPosition] = useState<Position>(() => pages.get(key) ?? { history: [], text: '' });
  const restored = useRef(false);
  const [moved, setMoved] = useState(false);
  const { history, text } = position;
  const save = (next: Position) => {
    pages.set(key, next);
    if (pages.size > 80) pages.delete(pages.keys().next().value!);
    setPosition(next);
    setMoved(false);
  };
  const remember = (event: MouseEvent<HTMLElement>) => {
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    // Multiple queues share the screen. Only the most recently selected
    // list may take focus on return, even if its siblings load later.
    for (const sibling of listKinds) {
      const otherKey = pageKey(state.researchEntry, projectId, sibling);
      const previous = pages.get(otherKey);
      if (previous?.row) pages.set(otherKey, { ...previous, row: undefined });
    }
    restored.current = true;
    save({ history, text, row: link.getAttribute('href') ?? undefined, top: event.currentTarget.scrollTop });
  };
  // The list mounts after its asynchronous page has arrived.
  const restore = (root: HTMLElement | null) => {
    if (!root || restored.current || position.top === undefined) return;
    restored.current = true;
    root.scrollTop = position.top;
    if (!position.row) return;
    const links = [...root.querySelectorAll('a')];
    const row = links.find((link) => link.getAttribute('href') === position.row);
    if (!row) setMoved(true);
    (row ?? links[0])?.focus();
  };
  const filter = text.trim().toLowerCase();
  return {
    history, state, text, moved,
    setHistory: (next: string[]) => save({ history: next, text }),
    setText: (next: string) => save({ history, text: next }),
    matches: (...values: string[]) => values.some((value) => value.toLowerCase().includes(filter)),
    listProps: { onClickCapture: remember, ref: restore },
  };
}

export function ResearchFinder({ kind, list, path }: {
  kind: '项目' | '工单' | '交付';
  list: ReturnType<typeof useResearchList>;
  path: (id: string) => string;
}) {
  const id = useId();
  const navigate = useNavigate();
  const target = list.text.trim();
  const direct = validProjectResourceId(target);
  return (
    <form className="research-finder field" role="search" aria-label={kind + '查找'} onSubmit={(event) => {
      event.preventDefault();
      if (direct) navigate(path(target), { state: list.state });
    }}>
      <label className="field-label" htmlFor={id}>{kind} · 仅在本页查找</label>
      <div className="cluster">
        <input
          type="search" id={id} className="input" autoComplete="off" autoCapitalize="none" spellCheck={false}
          placeholder={kind === '交付' ? '交付 ID、工单 ID 或作者' : kind + '名称或 ID'}
          value={list.text} onChange={(event) => list.setText(event.target.value)}
          aria-describedby={id + '-hint'}
        />
        {list.text && <button type="button" className="button button-small button-quiet" onClick={() => {
          list.setText('');
          document.getElementById(id)?.focus();
        }}>清除</button>}
        <button type="submit" className="button button-small" disabled={!direct}>按{kind} ID 直达</button>
      </div>
      <span className="field-hint" id={id + '-hint'}>输入完整{kind} ID 可跨页直达。</span>
      {list.moved && <span role="status">原条目已移出本页，请查看更新后的列表。</span>}
    </form>
  );
}
