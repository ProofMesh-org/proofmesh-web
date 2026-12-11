/* Per-node 指导意见 editor (Engine `editGuidance` + `#guidance-dialog`). */

import { useLayoutEffect, useRef, useState } from 'react';
import { useApi } from '@/core/session';
import { commands } from '@/api/endpoints';
import { errorMessage, checkVerificationResult } from '@/api/client';
import { utf8Bytes } from '@/core/format';
import { useUI } from '@/core/ui';
import { MarkdownEditor } from '@/components/MarkdownPreview';

export interface GuidanceRequest {
  taskId: string;
  nodeId: string;
  guidance: string;
}

export function GuidanceDialog({
  request,
  onClose,
  onSaved,
}: {
  request: GuidanceRequest | null;
  onClose: () => void;
  onSaved: (nodeId: string, guidance: string) => void;
}) {
  const api = useApi();
  const { toast } = useUI();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const activeRequest = useRef<GuidanceRequest | null>(null);
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    activeRequest.current = request;
    const dialog = dialogRef.current;
    if (request && dialog) {
      setValue(request.guidance || '');
      setError('');
      setPending(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog?.open) {
      dialog.close();
    }
    return () => { activeRequest.current = null; };
  }, [request]);

  const save = async () => {
    if (!request || pending) return;
    if (utf8Bytes(value) > 4096) {
      setError('指导意见限 4096 个 UTF-8 字节');
      return;
    }
    setPending(true);
    setError('');
    try {
      const result = await commands.nodeCommand(api, request.taskId, request.nodeId, 'guidance', {
        guidance: value,
      });
      checkVerificationResult(result);
      toast(activeRequest.current === request ? '指导意见已保存' : `${request.nodeId} 的指导意见已保存`);
      onSaved(request.nodeId, value);
      if (activeRequest.current === request) onClose();
    } catch (caught) {
      const message = errorMessage(caught);
      if (activeRequest.current === request) setError(message);
      else toast(`未能保存 ${request.nodeId} 的指导意见：${message}`, 'danger');
    } finally {
      if (activeRequest.current === request) setPending(false);
    }
  };

  if (!request) return null;

  return (
    <dialog
      id="guidance-dialog"
      aria-labelledby="guidance-title"
      ref={dialogRef}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2 id="guidance-title">{`设置 ${request.nodeId} 的指导意见`}</h2>
        <MarkdownEditor
          idPrefix="guidance"
          ariaLabel="指导意见编辑模式"
          textareaId="guidance-content"
          value={value}
          onChange={setValue}
          rows={6}
          readOnly={pending}
          describedBy="guidance-format"
          label="指导意见"
        >
          <p id="guidance-format">
            <small>
              支持纯文本、Markdown（含表格与 Lean 代码块）与 LaTeX：行内 <code>$x^2$</code> 或{' '}
              <code>\(x^2\)</code>，独立 <code>$$x^2$$</code> 或 <code>\[x^2\]</code>。限 4096 个
              UTF-8 字节。
            </small>
          </p>
          <div className="row">
            <button type="submit" value="save" disabled={pending}>
              保存指导
            </button>
            <button type="button" onClick={onClose} formNoValidate>
              关闭
            </button>
          </div>
          <output id="guidance-error" aria-live="polite">
            {pending ? '正在保存，可以关闭此窗口。' : error}
          </output>
        </MarkdownEditor>
      </form>
    </dialog>
  );
}
