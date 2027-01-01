/* Create a v4 research project with an explicit visibility choice. */

import { memo, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { ProjectVisibility } from '@/api/types';
import { Modal } from '@/components/ui';
import { useSessionAccess } from '@/core/session';
import type { ProjectSummary } from './memberReads';

const PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_TITLE_BYTES = 256;
const UTF8_ENCODER = new TextEncoder();

export const CreateProjectModal = memo(function CreateProjectModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (project: ProjectSummary) => void;
}) {
  const session = useSessionAccess();
  const [projectId, setProjectId] = useState('');
  const [title, setTitle] = useState('');
  const [visibility, setVisibility] = useState<ProjectVisibility>('private');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const formId = useId();

  useEffect(() => {
    if (!open) return;
    submittingRef.current = false;
    setProjectId('');
    setTitle('');
    setVisibility('private');
    setBusy(false);
    setError(null);
  }, [open]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current || busy) return;
    const id = projectId.trim();
    const name = title.trim();
    if (!PROJECT_ID_RE.test(id)) {
      setError('项目 ID 需为 1–128 个 ASCII 字母、数字或 - _ : .，且以字母或数字开头。');
      return;
    }
    if (!name) {
      setError('请填写项目名称。');
      return;
    }
    if (UTF8_ENCODER.encode(name).length > MAX_TITLE_BYTES) {
      setError('项目名称不能超过 256 字节。');
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const created = await commands.createMemberProject(session.client, {
        project_id: id,
        title: name,
        visibility,
      });
      if (
        !created
        || created.project_id !== id
        || created.visibility !== visibility
        || typeof created.owner_id !== 'string'
        || !created.owner_id
      ) {
        throw new Error('创建项目响应格式不符合 v4 契约，请确认 Host 版本。');
      }
      onCreated({ project_id: created.project_id, title: name, owner_id: created.owner_id, visibility: created.visibility });
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      title="新建项目"
      size="sm"
      footer={
        <>
          <button type="button" className="button button-small button-quiet" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" form={formId} className="button button-small button-primary" disabled={busy}>
            {busy ? '正在创建…' : '创建项目'}
          </button>
        </>
      }
    >
      <form id={formId} className="stack" data-gap="sm" onSubmit={submit} autoComplete="off">
        {error ? <p role="alert" className="hint">{error}</p> : null}
        <div className="field">
          <label className="field-label" htmlFor="project-create-id">项目 ID</label>
          <input
            id="project-create-id"
            className="input"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            placeholder="例如 parity-725"
            autoComplete="off"
            required
          />
          <span className="field-hint">创建后不可修改；仅允许 ASCII 字母、数字与 - _ : .</span>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="project-create-title">项目名称</label>
          <input
            id="project-create-title"
            className="input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="公开显示的项目名称"
            autoComplete="off"
            required
          />
          <span className="field-hint">最长 256 字节</span>
        </div>
        <fieldset className="field project-visibility-field">
          <legend className="field-label">可见性</legend>
          <label className="project-visibility-option">
            <input
              type="radio"
              name="project-visibility"
              value="private"
              checked={visibility === 'private'}
              onChange={() => setVisibility('private')}
            />
            <span>私有（private）</span>
          </label>
          <span className="field-hint">仅项目成员可见，匿名与非成员访问返回 404</span>
          <label className="project-visibility-option">
            <input
              type="radio"
              name="project-visibility"
              value="public"
              checked={visibility === 'public'}
              onChange={() => setVisibility('public')}
            />
            <span>公开（public）</span>
          </label>
          <span className="field-hint">所有访客可只读浏览项目、工单与交付；写操作仍仅限项目内具名成员</span>
        </fieldset>
      </form>
    </Modal>
  );
});
