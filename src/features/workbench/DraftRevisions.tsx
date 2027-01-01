import { createContext, useContext, useLayoutEffect, useState } from 'react';
import type { NodeRow } from '@/api/types';
import { CopyButton, useConfirm } from '@/components/ui';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';

const emptyText = { proofBody: '', helpers: '', importsRaw: '' };
type DraftText = typeof emptyText;
interface Draft extends DraftText {
  nodeId: string;
  version?: number;
  revision: number;
}

function hasText(draft: Draft) {
  return Boolean(draft.proofBody || draft.helpers || draft.importsRaw);
}

// This object belongs to the panel keyed by task, member and credential
// generation. Never retain a server response, query, job result or lease here.
// Editors mirror only committed local edits so typing does not re-render the tree.
export function createLocalEdits() {
  return {
    drafts: [] as Draft[],
    defaultNodeId: undefined as string | undefined,
    note: { kind: 'proof_idea', nodeId: '', content: '' },
    strategy: '',
    submissions: new Map<string, string>(),
  };
}

export const LocalEditsContext = createContext<ReturnType<typeof createLocalEdits> | null>(null);

export function useLocalEdits() {
  const panel = useContext(LocalEditsContext);
  const [standalone] = useState(createLocalEdits);
  return panel ?? standalone;
}

function NoteCopy({ text }: { text: string }) {
  return text ? (
    <div>
      <h3>未发布的笔记</h3>
      <CopyButton text={text} label="未发布的笔记" />
      <pre className="wb-pre-plain wb-scroll-pre">{text}</pre>
    </div>
  ) : null;
}

export function UnavailableNotes({ message, retry }: { message: string; retry: () => void }) {
  const edits = useLocalEdits();
  return (
    <section className="card stack" aria-label="笔记与公告时间线">
      <div role="alert">
        <p>读取笔记失败：{message}</p>
        <button type="button" className="button button-small" onClick={retry}>重试</button>
      </div>
      <NoteCopy text={edits.note.content} />
    </section>
  );
}

export function StrategyBackup({ copies, discard }: { copies: string[]; discard: () => void }) {
  const confirm = useConfirm();
  const text = copies.join('\n\n');
  return (
    <section className="card stack" aria-label="未保存的策略或审批说明">
      <p>以下是失去访问权限前的本地修改。请重新核对策略或提案，这些内容不会自动应用。</p>
      <pre className="wb-pre-plain wb-scroll-pre">{text}</pre>
      <div className="cluster">
        <CopyButton text={text} label="策略或审批说明" />
        <button type="button" className="button button-small" onClick={async () => {
          if (await confirm({ title: '丢弃本地策略和审批说明副本？', confirmLabel: '确认丢弃', tone: 'danger' })) discard();
        }}>丢弃副本</button>
      </div>
    </section>
  );
}

export function LocalEditsPreview({ edits }: { edits: ReturnType<typeof createLocalEdits> }) {
  return (
    <section className="card stack" aria-label="本地未保存内容">
      <p>暂时无法核对任务。以下仅显示本页输入，可复制备份。恢复访问后可继续编辑。</p>
      {edits.drafts.filter(hasText).map((draft) => (
        <div key={JSON.stringify([draft.nodeId, draft.version])}>
          <h3>节点 {draft.nodeId} · 版本 {draft.version ?? '未知'}</h3>
          <DraftCopies draft={draft} preview />
        </div>
      ))}
      <NoteCopy text={edits.note.content} />
    </section>
  );
}

export function useDraftRevisions(
  nodeId: string, selected: NodeRow | null, setDraftDirty?: (dirty: boolean) => void,
) {
  const edits = useLocalEdits();
  const [drafts, setDrafts] = useState<Draft[]>(() => edits.drafts);
  useLayoutEffect(() => { edits.drafts = drafts; }, [drafts, edits]);
  const version = selected?.version;
  const matches = (draft: Draft) => draft.nodeId === nodeId && draft.version === version;
  const current = selected && drafts.find(matches);
  // Keep a removed or superseded draft selectable for copying, but never send
  // it as the proof of a different proposition without an explicit decision.
  const previous = !current ? drafts.find((draft) => draft.nodeId === nodeId && hasText(draft)) : undefined;
  const draft = current ?? previous ?? { ...emptyText, nodeId, version, revision: 0 };
  const readOnly = !selected || Boolean(previous);
  const dirty = drafts.some(hasText);
  useUnsavedDraftGuard(dirty);
  useLayoutEffect(() => { setDraftDirty?.(dirty); }, [dirty, setDraftDirty]);

  function write(changes: Partial<DraftText>) {
    if (!selected) return;
    setDrafts((all) => {
      const existing = all.find(matches);
      const next = {
        ...emptyText, ...existing, ...changes, nodeId, version, revision: (existing?.revision ?? 0) + 1,
      };
      return [next, ...all.filter((item) => !matches(item))];
    });
  }

  function updateDraft(field: keyof DraftText, value: string) {
    if (!readOnly) write({ [field]: value });
  }

  function startVersion(reuse: boolean) {
    if (!previous) return;
    const { proofBody, helpers, importsRaw } = previous;
    write(reuse ? { proofBody, helpers, importsRaw } : emptyText);
  }

  return {
    draft, previous, readOnly, updateDraft, startVersion,
    others: drafts.filter((item) => item !== draft && hasText(item)),
  };
}

export function DraftCopies({ draft, preview = false }: { draft: Draft; preview?: boolean }) {
  const fields = [
    ['草稿正文', draft.proofBody], ['辅助引理', draft.helpers], ['额外导入', draft.importsRaw],
  ];
  return (
    <div className={preview ? 'stack' : 'cluster'}>
      {fields.map(([label, text]) => text && (
        <div key={label}>
          <div className="cluster">
            <span className="hint">{label}</span>
            <CopyButton text={text} label={label} />
          </div>
          {preview && <pre className="wb-pre-plain wb-scroll-pre">{text}</pre>}
        </div>
      ))}
    </div>
  );
}

export function OtherDrafts({ drafts }: { drafts: Draft[] }) {
  if (!drafts.length) return null;
  return (
    <details className="wb-disclosure">
      <summary>其他未保存的草稿（{drafts.length}）</summary>
      {drafts.map((draft) => (
        <details key={JSON.stringify([draft.nodeId, draft.version])} className="wb-disclosure">
          <summary>节点 {draft.nodeId} · 版本 {draft.version ?? '未知'}</summary>
          <DraftCopies draft={draft} preview />
        </details>
      ))}
    </details>
  );
}
