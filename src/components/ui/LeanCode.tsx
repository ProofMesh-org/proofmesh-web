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

const INITIAL_RENDERED_LINES = 600;
const LOAD_MORE_LINES = 1200;
const MAX_DIRECT_EXPAND_LINES = 10_000;

function sliceVisibleLines(
  code: string,
  maxLines: number,
): { slice: string; totalLines: number; renderedLines: number } {
  let totalLines = 1;
  let cutIndex = -1;
  for (let i = 0; i < code.length; i += 1) {
    const ch = code.charCodeAt(i);
    if (ch === 13 || ch === 10) {
      const lineBreakStart = i;
      if (ch === 13 && code.charCodeAt(i + 1) === 10) i += 1;
      if (totalLines === maxLines && cutIndex === -1) {
        cutIndex = lineBreakStart;
      }
      totalLines += 1;
    }
  }
  if (cutIndex === -1) {
    return { slice: code, totalLines, renderedLines: totalLines };
  }
  return { slice: code.slice(0, cutIndex), totalLines, renderedLines: maxLines };
}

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
  const [limitState, setLimitState] = useState<{ code: string; limit: number }>(() => ({
    code,
    limit: INITIAL_RENDERED_LINES,
  }));
  const maxLines = limitState.code === code ? limitState.limit : INITIAL_RENDERED_LINES;
  const { slice, totalLines, renderedLines } = useMemo(
    () => sliceVisibleLines(code, maxLines),
    [code, maxLines],
  );
  const lines = useMemo(() => tokenizeLeanLines(slice), [slice]);
  const lastLine = startLine + totalLines - 1;
  const remainingLines = Math.max(0, totalLines - renderedLines);
  const hasMoreLines = remainingLines > 0;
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
          {hasMoreLines ? (
            <div
              className="cluster"
              role="status"
              style={{
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                padding: '8px 12px',
                borderTop: '1px solid var(--border, rgba(128, 128, 128, 0.2))',
              }}
            >
              <span className="hint">
                已渲染前 {renderedLines.toLocaleString('zh-CN')} / {totalLines.toLocaleString('zh-CN')} 行（复制与下载仍包含完整源码）
              </span>
              <div className="cluster" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="lean-code-toggle"
                  onClick={() =>
                    setLimitState({
                      code,
                      limit: Math.min(totalLines, maxLines + LOAD_MORE_LINES),
                    })
                  }
                >
                  继续加载 {Math.min(LOAD_MORE_LINES, remainingLines).toLocaleString('zh-CN')} 行
                </button>
                {totalLines <= MAX_DIRECT_EXPAND_LINES && remainingLines > LOAD_MORE_LINES ? (
                  <button
                    type="button"
                    className="lean-code-toggle"
                    onClick={() => setLimitState({ code, limit: totalLines })}
                  >
                    显示全部
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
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
