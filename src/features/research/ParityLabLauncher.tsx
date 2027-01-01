/* Dedicated Parity-Lab 1218 (#725) overview and one-click bootstrap launcher.
 *
 * Shown on /projects/parity-lab-1218 when the project has not been created yet
 * (HTTP 404) or when the parity-725 workbench manifest has not been bound yet.
 * Anonymous and non-planner visitors only ever see read-only status & sign-in
 * guidance; authorized planners/admins can launch the formal project in one
 * click (POST /projects -> PUT /benches/parity-725 -> optional starter probe). */

import { memo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { commands, paths } from '@/api/endpoints';
import type { ProjectVisibility } from '@/api/types';
import { Badge } from '@/components/ui';
import { githubBindingState, useSessionAccess } from '@/core/session';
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

function parseMemberList(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[\s,，;；]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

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
}: {
  mode: 'not-created' | 'missing-bench';
  ownerId?: string;
  onLaunched: () => void;
  onRecheck?: () => void;
  rechecking?: boolean;
}) {
  const session = useSessionAccess();
  const [visibility, setVisibility] = useState<ProjectVisibility>('public');
  const [membersText, setMembersText] = useState('');
  const [seedWork, setSeedWork] = useState(true);
  const [busy, setBusy] = useState(false);
  const [stepMessage, setStepMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createdLocally, setCreatedLocally] = useState(false);
  const [boundLocally, setBoundLocally] = useState(false);

  const boundMember = session.connected && session.memberId !== null && !session.verifierOnly;
  const canLaunch =
    mode === 'not-created'
      ? boundMember && session.isPlanner
      : boundMember && session.isPlanner && (!ownerId || session.memberId === ownerId);
  const binding = githubBindingState(session.bootstrap);

  const launch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !canLaunch) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === 'not-created' && !createdLocally) {
        setStepMessage(`1/3 正在创建项目 ${PARITY_LAB_PROJECT_ID}…`);
        const members = parseMemberList(membersText);
        await commands.createMemberProject(session.client, {
          project_id: PARITY_LAB_PROJECT_ID,
          title: PARITY_LAB_TITLE,
          visibility,
          ...(members.length > 0 ? { members } : {}),
        });
        setCreatedLocally(true);
      }

      if (!boundLocally) {
        setStepMessage(`2/3 正在绑定研究台清单 ${PARITY_LAB_BENCH_ID} v${PARITY_LAB_MANIFEST_VERSION}…`);
        await commands.bindProjectBench(session.client, PARITY_LAB_PROJECT_ID, PARITY_LAB_BENCH_ID, {
          expected_revision: 0,
          enabled: true,
          manifest: PARITY_LAB_MANIFEST,
        });
        setBoundLocally(true);
      }

      if (seedWork) {
        setStepMessage(`3/3 正在发布首条基线探针工单 ${PARITY_LAB_DEFAULT_WORK.work_id}…`);
        await commands.createProjectWork(session.client, PARITY_LAB_PROJECT_ID, PARITY_LAB_DEFAULT_WORK);
      }

      setStepMessage('Parity-Lab 1218 已启动，正在载入工作台…');
      onLaunched();
    } catch (cause) {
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
              {mode === 'not-created'
                ? `启动 ${PARITY_LAB_TITLE}`
                : `绑定 ${PARITY_LAB_BENCH_ID} 研究台清单`}
            </h2>
            <p className="hint">
              {boundLocally
                ? '已绑定研究台。重试仅发布选中的基线工单，取消勾选可直接进入工作台。'
                : mode === 'not-created' && !createdLocally
                  ? `当前 Host 尚未初始化正式项目 ${PARITY_LAB_PROJECT_ID}。启动后将创建项目并绑定固定版 ${PARITY_LAB_BENCH_ID} v${PARITY_LAB_MANIFEST_VERSION} 清单。`
                  : `项目 ${PARITY_LAB_PROJECT_ID} 已创建，尚未绑定 ${PARITY_LAB_BENCH_ID} v${PARITY_LAB_MANIFEST_VERSION} 研究台清单。`}
            </p>
          </div>
          {onRecheck ? (
            <button type="button" className="button button-small" disabled={rechecking || busy} onClick={onRecheck}>
              {rechecking ? '检查中…' : '重新检查'}
            </button>
          ) : null}
        </div>

        {canLaunch ? (
          <form className="stack" data-gap="sm" onSubmit={launch}>
            {error ? <p role="alert" className="notice">{error}</p> : null}
            {stepMessage ? <p role="status" className="hint">{stepMessage}</p> : null}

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
                      onChange={() => setVisibility('public')}
                    />
                    <span>公开（public · 推荐，允许访客只读浏览工单与交付）</span>
                  </label>
                  <label className="project-visibility-option">
                    <input
                      type="radio"
                      name="parity-lab-visibility"
                      value="private"
                      checked={visibility === 'private'}
                      onChange={() => setVisibility('private')}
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
                    onChange={(event) => setMembersText(event.target.value)}
                    placeholder="例如 researcher-a, planner-b（创建者会自动成为项目所有者）"
                    autoComplete="off"
                  />
                  <span className="field-hint">
                    注意：Host 禁止自审，建议至少添加一名其他成员用于 725 实验提交或非作者复核。
                  </span>
                </div>
              </>
            ) : null}

            <label className="project-visibility-option">
              <input
                type="checkbox"
                checked={seedWork}
                disabled={busy}
                onChange={(event) => setSeedWork(event.target.checked)}
              />
              <span>
                同步发布首条基线探针工单（<code>{PARITY_LAB_DEFAULT_WORK.work_id}</code>，reflection_small explore N ≤ 1006）。
                此工单只做人工复核。需要自动复算时，请取消勾选，进入工作台后选用自动复算模板。
              </span>
            </label>

            <div className="cluster">
              <button type="submit" className="button button-small button-primary" disabled={busy}>
                {busy
                  ? '正在启动…'
                  : mode === 'not-created'
                    ? '启动 Parity-Lab 1218 项目'
                    : `绑定 ${PARITY_LAB_BENCH_ID} 研究台`}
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
                ? '仅具备管理员（admin）或已开启建单权限的规划者（planner）身份可在此一键启动 Parity-Lab 1218 项目。'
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
