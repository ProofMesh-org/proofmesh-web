import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { CopyButton } from './CopyButton';
import { Modal } from './Modal';
import { leanTokenClass, tokenizeLeanLines } from '@/core/lean';

export interface LeanCodeProps {
  code: string;
  title?: ReactNode;
  /** Number shown for the first line. */
  startLine?: number;
  /** Initial soft-wrap state; the reader can toggle it. */
  wrap?: boolean;
  /** Maximum body height in px before it scrolls. */
  maxHeight?: number;
  /** Accessible name of the copy button. */
  copyLabel?: string;
  /** Allow opening the full code in an unconstrained modal on demand. */
  expandable?: boolean;
  /** Optional download callback (e.g. downloading a .lean file). */
  onDownload?: () => void;
  /** Button text for the download action (default: "下载 .lean"). */
  downloadLabel?: string;
}

/** CopyButton prefixes its label with “复制”, so pass only the object noun. */
const copyNoun = (label: string) => (label.startsWith('复制') ? label.slice(2) || label : label);

/** Read-only, syntax-highlighted Lean 4 source with a line-number gutter. Text only: no HTML injection. */
export function LeanCode({
  code,
  title,
  startLine = 1,
  wrap = true,
  maxHeight,
  copyLabel = '复制代码',
  expandable = false,
  onDownload,
  downloadLabel = '下载 .lean',
}: LeanCodeProps) {
  const [wrapped, setWrapped] = useState(wrap);
  const [expandedOpen, setExpandedOpen] = useState(false);
  const lines = useMemo(() => tokenizeLeanLines(code), [code]);
  const lastLine = startLine + lines.length - 1;
  const bodyStyle = {
    '--lean-gutter': `${String(lastLine).length}ch`,
    ...(maxHeight ? { maxHeight: `${maxHeight}px` } : {}),
  } as CSSProperties;
  const regionLabel = typeof title === 'string' ? `${title}（Lean 源码）` : 'Lean 源码';

  return (
    <>
      <figure className="lean-code" data-wrap={wrapped ? 'true' : 'false'}>
        {title ? <figcaption className="lean-code-title">{title}</figcaption> : null}
        <div className="lean-code-actions">
          <button
            type="button"
            className="lean-code-toggle"
            aria-pressed={wrapped}
            onClick={() => setWrapped((value) => !value)}
          >
            自动换行
          </button>
          {expandable ? (
            <button
              type="button"
              className="lean-code-toggle"
              onClick={() => setExpandedOpen(true)}
            >
              查看完整
            </button>
          ) : null}
          {onDownload ? (
            <button
              type="button"
              className="lean-code-toggle"
              onClick={onDownload}
            >
              {downloadLabel}
            </button>
          ) : null}
          <CopyButton text={code} label={copyNoun(copyLabel)} />
        </div>
        <div className="lean-code-body" style={bodyStyle} role="region" aria-label={regionLabel} tabIndex={0}>
          <pre>
            <code>
              {lines.map((tokens, index) => (
                <span className="lean-line" key={index}>
                  <span className="lean-ln" aria-hidden="true">
                    {startLine + index}
                  </span>
                  <span className="lean-src">
                    {tokens.map((token, position) => {
                      const className = leanTokenClass(token.kind);
                      return className ? (
                        <span key={position} className={className}>
                          {token.text}
                        </span>
                      ) : (
                        token.text
                      );
                    })}
                  </span>
                </span>
              ))}
            </code>
          </pre>
        </div>
      </figure>
      {expandable ? (
        <Modal
          open={expandedOpen}
          onClose={() => setExpandedOpen(false)}
          title={typeof title === 'string' ? title : '完整 Lean 源码'}
          size="lg"
          footer={
            <>
              {onDownload ? (
                <button type="button" className="button button-small button-quiet" onClick={onDownload}>
                  {downloadLabel}
                </button>
              ) : null}
              <CopyButton text={code} label={copyNoun(copyLabel)} />
              <button type="button" className="button button-small button-primary" onClick={() => setExpandedOpen(false)}>
                关闭
              </button>
            </>
          }
        >
          <LeanCode code={code} startLine={startLine} wrap={wrapped} copyLabel={copyLabel} />
        </Modal>
      ) : null}
    </>
  );
}
