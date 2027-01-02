/* Markdown body + edit/preview tabs used by workbench notes and planner guidance. */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';

// Plain guidance should not fetch the parser. Formatted text and math use
// the same restricted pipeline, but only potential TeX loads KaTeX + fonts.
type Renderer = Pick<typeof import('@/core/markdown'), 'renderMarkdown'>;
function lazyRenderer(load: () => Promise<Renderer>) {
  let cached: Renderer | undefined;
  let pending: Promise<Renderer> | undefined;
  return {
    peek: () => cached,
    read: () => pending ??= load().then(
      (module) => (cached = module),
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    ),
  };
}
const renderers = {
  basic: lazyRenderer(() => import('@/core/markdownBase')),
  math: lazyRenderer(() => import('@/core/markdown')),
};

type BodyProps = { source: string | null | undefined; className?: string };

export function MarkdownBody({ source, className }: BodyProps) {
  if (!source?.trim()) return null;
  if (source === source.trim() && /^[\p{L}\p{N}\p{M} ，。、；：？！]+$/u.test(source)) {
    return <div className={className} data-markdown-body><p>{source}</p></div>;
  }
  const kind = /\$|\\[\[(]/.test(source) ? 'math' : 'basic';
  return <FormattedBody key={kind} kind={kind} source={source} className={className} />;
}

function FormattedBody({ source, className, kind }: BodyProps & { kind: keyof typeof renderers }) {
  const renderer = renderers[kind];
  const [module, setModule] = useState(renderer.peek);
  const [failed, setFailed] = useState(false);
  const needed = !module && !failed;
  useEffect(() => {
    if (!needed) return;
    let active = true;
    renderer.read().then(
      (loaded) => { if (active) setModule(loaded); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [needed, renderer]);
  const html = useMemo(() => module?.renderMarkdown(source), [module, source]);
  // React escapes the current text while loading or on a chunk failure.
  // Never render an earlier preview after the source/identity changes.
  if (!module && source?.trim()) {
    return (
      <div className={className} aria-busy={needed}>
        <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{source}</div>
        {failed && (
          <p className="hint" role="status">
            排版资源加载失败，当前显示原文。{' '}
            <button type="button" className="text-button" onClick={() => setFailed(false)}>重试加载</button>
          </p>
        )}
      </div>
    );
  }
  if (!html) return null;
  return <div className={className} data-markdown-body dangerouslySetInnerHTML={{ __html: html }} />;
}

export interface MarkdownEditorProps {
  idPrefix: string;
  ariaLabel: string;
  textareaId?: string;
  textareaRef?: Ref<HTMLTextAreaElement>;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  required?: boolean;
  readOnly?: boolean;
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
  className?: string;
}

/** Editor with 编辑 / 预览 tabs; the controlled draft is never rewritten by preview rendering. */
export function MarkdownEditor({
  idPrefix,
  ariaLabel,
  textareaId,
  textareaRef,
  value,
  onChange,
  rows = 6,
  required,
  readOnly,
  invalid,
  describedBy,
  placeholder,
  className,
}: MarkdownEditorProps) {
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const modeTabsRef = useSlidingIndicator<HTMLDivElement>(mode);
  const editTab = useRef<HTMLButtonElement>(null);
  const previewTab = useRef<HTMLButtonElement>(null);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    let next: typeof mode;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight':
        next = event.currentTarget === editTab.current ? 'preview' : 'edit';
        break;
      case 'Home':
        next = 'edit';
        break;
      case 'End':
        next = 'preview';
        break;
      default:
        return;
    }
    event.preventDefault();
    setMode(next);
    (next === 'edit' ? editTab : previewTab).current?.focus();
  };

  return (
    <>
      <div ref={modeTabsRef} className="editor-tabs sliding-tabs" role="tablist" aria-label={ariaLabel}>
        <span className="sliding-indicator" aria-hidden="true" />
        <button
          type="button"
          className="editor-tab"
          role="tab"
          aria-selected={mode === 'edit'}
          aria-controls={`${idPrefix}-panel-edit`}
          tabIndex={mode === 'edit' ? 0 : -1}
          ref={editTab}
          onClick={() => setMode('edit')}
          onKeyDown={onTabKeyDown}
          id={`${idPrefix}-mode-edit`}
        >
          编辑
        </button>
        <button
          type="button"
          className="editor-tab"
          role="tab"
          aria-selected={mode === 'preview'}
          aria-controls={`${idPrefix}-panel-preview`}
          tabIndex={mode === 'preview' ? 0 : -1}
          ref={previewTab}
          onClick={() => setMode('preview')}
          onKeyDown={onTabKeyDown}
          id={`${idPrefix}-mode-preview`}
        >
          预览
        </button>
      </div>
      <div
        id={`${idPrefix}-panel-edit`}
        role="tabpanel"
        aria-labelledby={`${idPrefix}-mode-edit`}
        hidden={mode !== 'edit'}
      >
        <textarea
          ref={textareaRef}
          id={textareaId}
          className={className ?? 'textarea'}
          rows={rows}
          value={value}
          readOnly={readOnly}
          required={required && mode === 'edit'}
          aria-required={required}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      <div
        className="editor-preview"
        id={`${idPrefix}-panel-preview`}
        role="tabpanel"
        aria-labelledby={`${idPrefix}-mode-preview`}
        hidden={mode !== 'preview'}
        tabIndex={0}
      >
        {mode === 'preview' ? (
          value.trim() ? (
            <MarkdownBody source={value} />
          ) : (
            <p className="hint">暂无可预览内容</p>
          )
        ) : null}
      </div>
    </>
  );
}
