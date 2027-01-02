/* Create a v4 research project with an explicit visibility choice. */

import { memo, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { ProjectVisibility } from '@/api/types';
import { HealthRecoveryCard } from '@/components/HealthRecoveryCard';
import { Modal, useConfirm } from '@/components/ui';
import { useSession } from '@/core/session';
import type { ProjectSummary } from './memberReads';
import { canCreateProject, parseProjectMembers, validProjectResourceId } from './projectAccess';
import { ResearchLeaveGuard } from './researchDrafts';

const MAX_TITLE_BYTES = 256;
const UTF8_ENCODER = new TextEncoder();

interface CreateFormProps {
  conceal?: boolean;
  onClose: () => void;
  onCreated: (project: ProjectSummary, memberCount: number) => void;
}

export const CreateProjectModal = memo(function CreateProjectModal({ open, ...props }: CreateFormProps & { open: boolean }) {
  return open ? <CreateForm {...props} /> : null;
});

function CreateForm({ onClose, onCreated, conceal }: CreateFormProps) {
  const session = useSession();
  const confirm = useConfirm();
  const [projectId, setProjectId] = useState('');
  const [title, setTitle] = useState('');
  const [membersText, setMembersText] = useState('');
  const [visibility, setVisibility] = useState<ProjectVisibility>('private');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; checkId?: string } | null>(null);
  const [checked, setChecked] = useState(false);
  const submittingRef = useRef(false);
  const idRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const membersRef = useRef<HTMLTextAreaElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const formId = useId();
  const dirty = Boolean(projectId || title || membersText || visibility !== 'private');
  const blocked = !canCreateProject(session) || session.healthLoading || Boolean(session.healthError) || session.hostMaintenance;
  const id = projectId.trim();
  const name = title.trim();
  const idError = validProjectResourceId(id) ? null : '项目 ID 需为 1–128 个英文字母、数字或 - _ : .，以字母或数字开头，不能含连续两个点。';
  const titleError = !name || name.includes('\0') ? '请填写有效的项目名称。'
    : UTF8_ENCODER.encode(name).length > MAX_TITLE_BYTES ? '项目名称不能超过 256 字节。' : null;
  const { members, error: membersError } = parseProjectMembers(membersText, session.memberId);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const close = async () => {
    if (submittingRef.current) return;
    if (!dirty || await confirm({
      title: '放弃新建项目？',
      body: '尚未提交的项目信息和成员列表将被清除。',
      cancelLabel: '继续填写',
      confirmLabel: '放弃填写',
      tone: 'danger',
    })) onClose();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current || busy || blocked) return;
    setChecked(true);
    setError(null);
    if (idError || titleError || membersError) {
      (idError ? idRef : titleError ? titleRef : membersRef).current?.focus();
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      const created = await commands.createMemberProject(session.client, {
        project_id: id,
        title: name,
        visibility,
        ...(members.length ? { members } : {}),
      });
      if (
        !created
        || created.project_id !== id
        || created.visibility !== visibility
        || created.owner_id !== session.memberId
      ) {
        throw new Error('创建回执与项目、可见性或当前成员不一致。请先按项目 ID 查询结果，避免重复创建。');
      }
      onCreated({ project_id: id, title: name, owner_id: created.owner_id, visibility }, members.length);
      onClose();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        setError({ message: '这个项目 ID 已被使用。请先检查原项目，或换一个 ID。', checkId: id });
      } else if (!(cause instanceof ApiError) || cause.status === 0 || cause.status >= 500) {
        setError({ message: '创建结果尚未确认。' + errorMessage(cause), checkId: id });
      } else {
        setError({ message: errorMessage(cause) });
      }
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={close}
      title="新建项目"
      size="md"
      footer={
        <>
          <button type="button" className="button button-small button-quiet" onClick={close} disabled={busy}>
            取消
          </button>
          <button type="submit" form={formId} className="button button-small button-primary" disabled={busy || blocked}>
            {busy ? '正在创建…' : '创建项目'}
          </button>
        </>
      }
    >
      <ResearchLeaveGuard dirty={dirty} />
      {session.healthError && <HealthRecoveryCard />}
      {conceal && !session.healthError && <p role="status">正在校验身份，已暂时隐藏表单。</p>}
      <form id={formId} className="stack project-create-form" style={conceal ? { display: 'none' } : undefined}
        data-gap="sm" onSubmit={submit} autoComplete="off" noValidate>
        <p className="hint">所有者 <code>{session.memberId}</code> 自动加入。只有具备规划权限的具名项目成员能复核他人的交付。</p>
        {blocked && <p role="status">{session.hostMaintenance ? '站点维护中。' : '正在核对身份或当前无创建权限。'}已暂停提交。</p>}
        {error && (
          <p role="alert" className="field-error" tabIndex={-1} ref={errorRef}>
            {error.message}
            {error.checkId && (
              <Link to={'/projects/' + encodeURIComponent(error.checkId)} target="_blank" rel="noopener noreferrer">
                在新标签页核对项目 {error.checkId}
              </Link>
            )}
          </p>
        )}
        <div className="field">
          <label className="field-label" htmlFor="project-create-id">项目 ID</label>
          <input
            id="project-create-id"
            ref={idRef}
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            aria-invalid={checked && Boolean(idError)}
            aria-describedby="project-create-id-hint"
            className="input"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            placeholder="例如 parity-725"
            autoComplete="off"
            required
          />
          <span id="project-create-id-hint" className={checked && idError ? 'field-error' : 'field-hint'}>
            {checked && idError ? idError : '创建后不可修改。可用英文字母、数字、短横线、下划线、冒号和点。'}
          </span>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="project-create-title">项目名称</label>
          <input
            id="project-create-title"
            ref={titleRef}
            disabled={busy}
            aria-invalid={checked && Boolean(titleError)}
            aria-describedby="project-create-title-hint"
            className="input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="例如 数值实验记录"
            autoComplete="off"
            required
          />
          <span id="project-create-title-hint" className={checked && titleError ? 'field-error' : 'field-hint'}>
            {checked && titleError ? titleError : '最长 256 字节'}
          </span>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="project-create-members">初始协作成员 ID（可选）</label>
          <textarea
            id="project-create-members"
            ref={membersRef}
            className="textarea project-textarea-mono"
            rows={2}
            value={membersText}
            disabled={busy}
            onChange={(event) => setMembersText(event.target.value)}
            aria-invalid={Boolean(membersError)}
            aria-describedby="project-members-hint project-members-status"
            placeholder="例如 Lin, Chen"
            autoCapitalize="none"
            spellCheck={false}
          />
          <span id="project-members-hint" className="field-hint">
            用逗号、空格或换行分隔，区分大小写，去重后最多 128 人。创建后暂不支持补加成员。
          </span>
          <span id="project-members-status" role="status" className={membersError ? 'field-error' : 'field-hint'}>
            {membersError ?? (members.length
              ? '已填写 ' + members.length + ' 位其他成员。请确认其中有人具备规划权限，系统将在复核时核验。'
              : '可以单人试验，但你的交付缺少独立复核人。需要复核时，请在创建前加入另一位规划者。')}
          </span>
        </div>
        <fieldset className="field project-visibility-field" disabled={busy}>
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
          <span className="field-hint">所有访客可阅读项目、工单和交付。公开不会授予写入或复核权限。</span>
        </fieldset>
      </form>
    </Modal>
  );
}
