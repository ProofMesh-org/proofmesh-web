/* Markdown body + the edit/preview editor tabs used by guidance and notes. */

import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { markdownPreviewLine, renderMarkdown } from '@/core/markdown';

export function MarkdownBody({ source, className }: { source: string | null | undefined; className?: string }) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  if (!html) return null;
  return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function MarkdownPreviewLine({ source }: { source: string | null | undefined }) {
  return <>{markdownPreviewLine(source)}</>;
}

export interface MarkdownEditorProps {
  idPrefix: string;
  ariaLabel: string;
  /** Textarea content id, e.g. `guidance-content`. */
  textareaId?: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  required?: boolean;
  readOnly?: boolean;
  describedBy?: string;
  label: ReactNode;
  children?: ReactNode;
}

/** Editor with 编辑 / 预览 tabs; preview is only rendered when opened. */
export function MarkdownEditor({
  idPrefix,
  ariaLabel,
  textareaId,
  value,
  onChange,
  rows = 6,
  required,
  readOnly,
  describedBy,
  label,
  children,
}: MarkdownEditorProps) {
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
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
      <div className="editor-tabs" role="tablist" aria-label={ariaLabel}>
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
        <label>
          {label}
          <textarea
            id={textareaId}
            rows={rows}
            value={value}
            readOnly={readOnly}
            required={required}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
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
            <p className="note">暂无可预览内容</p>
          )
        ) : null}
      </div>
      {children}
    </>
  );
}
