/* Dedicated Parity-Lab 1218 (#725) overview and one-click bootstrap launcher.
 *
 * A 404 does not establish absence. Creation requires an explicit choice.
 * Binding and optional seeding are separate, resumable stages. */

import { memo, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { commands, paths } from '@/api/endpoints';
import type { ProjectVisibility } from '@/api/types';
import { Badge } from '@/components/ui';
import { canCreateProject, canPlanProject, parseProjectMembers } from './projectAccess';
import { useResearchDraft } from './researchDrafts';
import { useQuery } from '@/core/hooks';
import { readWorkDetail } from './memberReads';
import { githubBindingState, useSession } from '@/core/session';
import {
  PARITY_LAB_BENCH_ID,
  PARITY_LAB_DEFAULT_WORK,
  PARITY_LAB_DIRECTIONS,
  PARITY_LAB_MANIFEST,
  PARITY_LAB_MANIFEST_VERSION,
  PARITY_LAB_PROJECT_ID,
  PARITY_LAB_REPO_URL,
  PARITY_LAB_TITLE,
} from './parityLab';

export const ParityLabOverviewBanner = memo(function ParityLabOverviewBanner() {
  return (
    <section className="card parity-lab-hero" aria-label="Parity-Lab 1218 研究概览">
      <div className="cluster project-browser-row-head">
        <div className="stack" data-gap="xs">
          <div className="cluster">
            <h2>{PARITY_LAB_TITLE}</h2>
            <Badge tone="flesh">#{725}</Badge>
            <Badge>{PARITY_LAB_BENCH_ID} v{PARITY_LAB_MANIFEST_VERSION}</Badge>
          </div>
          <p className="hint">
            围绕强哥德巴赫猜想奇偶性障碍的独立数值实验研究台；所有探针报告保留 <code>numerical</code> /{' '}
            <code>unverified</code> 证据边界，经非作者复核接受后可供同项目 Lean 4 研究台引用。
          </p>
        </div>
        <a
          className="button button-small button-quiet"
          href={PARITY_LAB_REPO_URL}
          target="_blank"
          rel="noreferrer"
        >
          725 研究台仓库
        </a>
      </div>
      <div className="parity-lab-tracks">
        {PARITY_LAB_DIRECTIONS.map((dir) => (
          <div className="parity-lab-track" key={dir.id}>
            <strong>方向 {dir.id} · {dir.label}</strong>
            <p className="hint">{dir.description}</p>
          </div>
        ))}
      </div>
    </section>
  );
});

export const ParityLabLauncher = memo(function ParityLabLauncher({
  mode,
  ownerId,
  onLaunched,
  onRecheck,
  rechecking = false,
  resourceMissing = false,
}: {
  mode: 'not-created' | 'missing-bench' | 'resume-seed';
  resourceMissing?: boolean;
  ownerId?: string;
  onLaunched: () => void;
  onRecheck?: () => void;
  rechecking?: boolean;
}) {
  const session = useSession();
  const draft = useResearchDraft('专属研究台', PARITY_LAB_PROJECT_ID, {
    visibility: 'private' as ProjectVisibility, membersText: '', seedWork: mode === 'not-created',
    createdLocally: false, boundLocally: false,
  });
  const { visibility, membersText, seedWork, createdLocally, boundLocally } = draft.value;
  const [creating, setCreating] = useState(draft.dirty);
  const [busy, setBusy] = useState(false);
  const [stepMessage, setStepMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canSeed = canCreateProject(session);
  const canLaunch = mode === 'not-created'
    ? resourceMissing && canSeed
    : canPlanProject(session) && session.memberId === ownerId;
  const blocked = rechecking || session.healthLoading || Boolean(session.healthError) || session.hostMaintenance;
  const active = useRef(false);
  const seedAllowed = useRef(false);
  useEffect(() => {
    active.current = canLaunch && !blocked;
    seedAllowed.current = canSeed;
    return () => { active.current = false; seedAllowed.current = false; };
  }, [canLaunch, blocked, canSeed]);
  const parsed = parseProjectMembers(membersText, session.memberId);
  const binding = githubBindingState(session.bootstrap);
  const resume = mode === 'resume-seed' && canLaunch && boundLocally && draft.dirty;
  const starter = useQuery({
    key: resume && canSeed && seedWork
      ? JSON.stringify(['pending-starter', session.authEpoch, session.memberId, PARITY_LAB_PROJECT_ID])
      : null,
    fetcher: (signal) => readWorkDetail(session.client, signal, PARITY_LAB_PROJECT_ID, PARITY_LAB_DEFAULT_WORK.work_id),
  });
  if (mode === 'resume-seed' && !resume) return null;
  const starterMissing = starter.error instanceof ApiError && starter.error.status === 404
    && starter.error.message === 'project_resource_not_found';
  const checkStarter = boundLocally && seedWork && canSeed && (!resume || starter.loading || !starterMissing);

  const launch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || blocked || checkStarter || !canLaunch || !active.current || (mode === 'not-created' && (!creating || parsed.error))) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === 'not-created' && !createdLocally) {
        setStepMessage(`1/3 正在创建项目 ${PARITY_LAB_PROJECT_ID}…`);
        const { members } = parsed;
        const result = await commands.createMemberProject(session.client, {
          project_id: PARITY_LAB_PROJECT_ID,
          title: PARITY_LAB_TITLE,
          visibility,
          ...(members.length > 0 ? { members } : {}),
        });
        if (!active.current) return;
        if (result.project_id !== PARITY_LAB_PROJECT_ID || (result.owner_id && result.owner_id !== session.memberId)) {
          throw new Error('创建回执与目标项目或所有者不一致，已停止。请重新检查项目。');
        }
        draft.patch({ createdLocally: true, membersText: '' });
      }

      if (!boundLocally) {
        setStepMessage(`2/3 正在绑定研究台清单 ${PARITY_LAB_BENCH_ID} v${PARITY_LAB_MANIFEST_VERSION}…`);
        const result = await commands.bindProjectBench(session.client, PARITY_LAB_PROJECT_ID, PARITY_LAB_BENCH_ID, {
          expected_revision: 0,
          enabled: true,
          manifest: PARITY_LAB_MANIFEST,
        });
        if (!active.current) return;
        if ((result.project_id && result.project_id !== PARITY_LAB_PROJECT_ID) ||
            (result.bench_id && result.bench_id !== PARITY_LAB_BENCH_ID) ||
            (result.manifest_version && result.manifest_version !== PARITY_LAB_MANIFEST_VERSION) ||
            result.enabled === false || !Number.isSafeInteger(result.revision) || result.revision <= 0) {
          throw new Error('绑定回执与目标研究台不一致，未发布首单。请重新检查项目。');
        }
        draft.patch({ boundLocally: true });
      }

      if (seedWork && canSeed && seedAllowed.current) {
        setStepMessage(`3/3 正在发布首条基线探针工单 ${PARITY_LAB_DEFAULT_WORK.work_id}…`);
        const result = await commands.createProjectWork(session.client, PARITY_LAB_PROJECT_ID, PARITY_LAB_DEFAULT_WORK);
        if (result.work_id !== PARITY_LAB_DEFAULT_WORK.work_id || result.project_id !== PARITY_LAB_PROJECT_ID) {
          throw new Error('首单回执与目标工单不一致，请重新检查后核对。');
        }
      }

      if (!active.current) return;
      draft.patch({ membersText: '', boundLocally: true }, false);
      setStepMessage('Parity-Lab 1218 已启动，正在载入工作台…');
      onLaunched();
    } catch (cause) {
      if (resume) starter.refresh();
      if (cause instanceof ApiError && cause.status === 409) {
        setError(cause.message === 'work_id_conflict'
          ? '同名基线工单已存在，原规格保持不变。请重新检查项目，用新工单 ID 发布探针。'
          : `启动遇到冲突（${cause.message}），已停止后续操作。请重新检查项目状态。`);
      } else {
        setError(errorMessage(cause));
      }
      setStepMessage(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack" data-gap="md">
      {mode === 'not-created' ? <ParityLabOverviewBanner /> : null}
      <section className="card parity-lab-launcher" aria-label="启动 Parity-Lab 1218 项目">
        <div className="cluster project-browser-row-head">
          <div className="stack" data-gap="xs">
            <h2>
              {resume ? '首单尚未确认' : mode === 'not-created' && !createdLocally
                ? '项目不存在或当前身份无权查看'
                : boundLocally ? '研究台已绑定' : `绑定 ${PARITY_LAB_BENCH_ID} 研究台清单`}
            </h2>
            <p className="hint">
              {boundLocally
                ? '已绑定研究台。重试仅发布选中的基线工单，取消勾选可直接进入工作台。'
                : mode === 'not-created' && !createdLocally
                  ? '私有项目也可能返回 404。请先核对账号、项目 ID 和成员资格，再重新检查。'
                  : `项目 ${PARITY_LAB_PROJECT_ID} 已创建，尚未绑定 ${PARITY_LAB_BENCH_ID} v${PARITY_LAB_MANIFEST_VERSION} 研究台清单。`}
            </p>
          </div>
          {onRecheck ? (
            <button type="button" className="button button-small" disabled={rechecking || busy || starter.loading} onClick={() => {
              if (resume) starter.refresh();
              onRecheck();
            }}>
              {rechecking ? '检查中…' : '重新检查'}
            </button>
          ) : null}
        </div>

        {canLaunch && mode === 'not-created' && !creating ? (
          <button type="button" className="button button-small" disabled={blocked} onClick={() => setCreating(true)}>
            已核实需要新建，查看创建选项
          </button>
        ) : canLaunch ? (
          <form className="stack" data-gap="sm" onSubmit={launch}>
            {error ? <p role="alert" className="notice">{error}</p> : null}
            {stepMessage ? <p role="status" className="hint">{stepMessage}</p> : null}
            {checkStarter && (!resume ? <p role="status">请先重新检查项目和首单状态，避免重复发布。</p>
              : starter.loading ? <p role="status">正在核对首单…</p>
              : starter.data ? (
                <p role="status">该编号已有工单，原规格保持不变。{' '}
                  <Link to={`/projects/${PARITY_LAB_PROJECT_ID}/work/${PARITY_LAB_DEFAULT_WORK.work_id}`}>查看已有首单</Link>
                </p>
              ) : <p role="alert">尚未确认首单状态。请重新检查，或取消勾选后进入研究台。</p>)}

            <dl className="project-detail-grid">
              <dt>正式名称</dt>
              <dd>{PARITY_LAB_TITLE}</dd>
              <dt>项目 ID</dt>
              <dd><code>{PARITY_LAB_PROJECT_ID}</code></dd>
              <dt>绑定研究台</dt>
              <dd>
                <code>{PARITY_LAB_BENCH_ID}</code> · v{PARITY_LAB_MANIFEST_VERSION}（
                <code>hypothesis_probe</code> / <code>probe_report</code> · <code>auto_accept_on_verify_pass: false</code>）
              </dd>
            </dl>

            {mode === 'not-created' && !createdLocally ? (
              <>
                <fieldset className="field project-visibility-field">
                  <legend className="field-label">项目可见性</legend>
                  <label className="project-visibility-option">
                    <input
                      type="radio"
                      name="parity-lab-visibility"
                      value="public"
                      checked={visibility === 'public'}
                      disabled={busy}
                      onChange={() => draft.patch({ visibility: 'public' })}
                    />
                    <span>公开（public · 允许访客只读浏览工单与交付）</span>
                  </label>
                  <label className="project-visibility-option">
                    <input
                      type="radio"
                      name="parity-lab-visibility"
                      value="private"
                      checked={visibility === 'private'}
                      disabled={busy}
                      onChange={() => draft.patch({ visibility: 'private' })}
                    />
                    <span>私有（private · 仅项目成员可见）</span>
                  </label>
                </fieldset>
                <div className="field">
                  <label className="field-label" htmlFor="parity-lab-members">
                    初始协作成员 ID（可选，逗号或空格分隔）
                  </label>
                  <input
                    id="parity-lab-members"
                    className="input"
                    value={membersText}
                    disabled={busy}
                    aria-invalid={Boolean(parsed.error)}
                    aria-describedby="parity-members-hint"
                    onChange={(event) => draft.patch({ membersText: event.target.value })}
                    placeholder="例如 researcher-a, planner-b（创建者会自动成为项目所有者）"
                    autoComplete="off"
                  />
                  <span className="field-hint" id="parity-members-hint" role={parsed.error ? 'alert' : undefined}>
                    {parsed.error ?? (parsed.members.length
                      ? `已列入 ${parsed.members.length} 名协作成员。请确认其中有具备规划权限的独立复核人。`
                      : '目前只有你。本人不能自审，建议创建时加入另一名具备规划权限的成员。当前页面不支持事后补人。')}
                  </span>
                </div>
              </>
            ) : null}

            {canSeed ? <label className="project-visibility-option">
              <input
                type="checkbox"
                checked={seedWork}
                disabled={busy}
                onChange={(event) => draft.patch({ seedWork: event.target.checked })}
              />
              <span>
                同步发布首条基线探针工单（<code>{PARITY_LAB_DEFAULT_WORK.work_id}</code>，reflection_small explore N ≤ 1006）。
                此工单只做人工复核。需要自动复算时，请取消勾选，进入工作台后选用自动复算模板。
              </span>
            </label> : <p className="hint">规划者建单已关闭，仍可仅绑定研究台。</p>}

            <div className="cluster">
              <button type="submit" className="button button-small button-primary" disabled={busy || blocked || checkStarter || Boolean(parsed.error)}>
                {busy
                  ? '正在启动…'
                  : mode === 'not-created'
                    ? '启动 Parity-Lab 1218 项目'
                    : boundLocally ? seedWork && canSeed ? '仅重试发布首单' : '进入研究台'
                    : seedWork && canSeed ? '绑定并发布首单' : `仅绑定 ${PARITY_LAB_BENCH_ID} 研究台`}
              </button>
              <Link className="button button-small button-quiet" to="/projects">
                返回全部项目
              </Link>
            </div>
          </form>
        ) : (
          <div className="stack" data-gap="xs">
            <p className="hint">
              {mode === 'not-created'
                ? '如需参与，请向所有者确认项目成员资格和站点是否已启用研究项目。'
                : `仅项目所有者（${ownerId ?? '未知'}）且具备规划者/管理员权限的账号可绑定研究台清单。`}
            </p>
            <div className="cluster">
              {!session.connected && session.bootstrap.github_enabled && binding !== 'unbound' ? (
                <a className="button button-small button-primary" href={paths.githubStart()}>
                  使用 GitHub 登录
                </a>
              ) : binding === 'unbound' ? (
                <Link className="button button-small button-primary" to="/account">
                  完成加入团队
                </Link>
              ) : !session.connected ? (
                <Link className="button button-small" to="/account">
                  前往个人中心登录
                </Link>
              ) : null}
              <Link className="button button-small button-quiet" to="/projects">
                查看全部项目
              </Link>
            </div>
          </div>
        )}
      </section>
    </div>
  );
});
