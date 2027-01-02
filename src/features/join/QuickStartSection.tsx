import { memo, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useHref } from 'react-router-dom';
import { hasPlannerCapability, hasPlannerFlow } from '@/api/config';
import { SITE } from '@/config/site';
import { InstallCommand } from '@/components/InstallCommand';
import { CopyButton } from '@/components/ui';
import { useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { MemberRoles } from './MemberRoles';
import { ConnectionCheck } from './ConnectionCheck';
import { VERIFIER_GUIDE } from './VerifierEnrollSection';
import { PLATFORMS, browserPlatform, installCommand, joinChoices, joinPath, type InstallRole, type Platform } from '@/core/install';
import type { useInstallation } from './useInstallation';

const ONBOARDING_DOC_URL = 'https://github.com/ProofMesh-org/ProofMesh/blob/main/docs/MEMBER_ONBOARDING.md';

interface QuickStartProps {
  installation: ReturnType<typeof useInstallation>;
  search: string;
}

export const QuickStartSection = memo(function QuickStartSection({ installation, search }: QuickStartProps) {
  const { bootstrap, bootstrapReady } = useSessionAccess();
  const { scripts, dev, canInstallVerifier, loading, problem, retry } = installation;
  const [initial] = useState(() => joinChoices(search));
  const [selected, setSelected] = useState(initial.roles);
  const [detected] = useState(browserPlatform);
  const [platform, setPlatform] = useState<Platform>(initial.platform || detected || 'linux');
  const [confirmedPlatform, setConfirmedPlatform] = useState(Boolean(initial.platform || detected));
  const tabsRef = useSlidingIndicator<HTMLDivElement>(confirmedPlatform ? platform : null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const baseId = useId();
  const handoffPath = useHref(joinPath(selected, confirmedPlatform ? platform : undefined));
  const handoff = new URL(handoffPath, location.origin).href;
  const current = PLATFORMS.find((item) => item.id === platform)!;
  const verifier = selected.includes('verifier');
  const assistant = selected.some((id) => id !== 'verifier');
  const [autoUpgradeFor, setAutoUpgradeFor] = useState<typeof bootstrap | null>(null);
  const autoUpgrade = verifier && canInstallVerifier && !dev && autoUpgradeFor === bootstrap;
  const unavailable: Partial<Record<InstallRole, string>> = {};
  if (!installation.supportsAssistant) {
    unavailable.prover = unavailable.planner = '本站未开放 AI 工具';
  }
  if (!hasPlannerCapability(bootstrap)) unavailable.planner = '本站未开放规划功能';
  if (!canInstallVerifier) {
    unavailable.verifier = bootstrap.remote_verifier === false ? '本站未开启独立核验'
      : !scripts.startsWith('https://') ? '核验节点需要 HTTPS'
      : '尚未确认核验服务可用';
  }
  const blocked = problem || selected.map((id) => unavailable[id]).find(Boolean)
    || (!selected.length && '请至少选择一个用途，再复制安装命令或代装提示词。')
    || (!confirmedPlatform && '请选择运行助手或节点的电脑系统。');
  const command = useMemo(() => blocked ? '' : installCommand(platform, scripts, {
    roles: selected, autoUpgrade: autoUpgrade ? 'enable' : 'disable',
  }), [blocked, platform, scripts, selected, autoUpgrade]);
  const prompt = useMemo(() => [
    `请帮我接入 ProofMesh，在 ${current.label} 安装 ${selected.join(' + ')}，使用站点返回的成员 ID。`,
    `使用安装命令 ${command}。`,
    '请先核对站点和 Python 3.11+。如需设备授权，由我本人在 GitHub 完成。请勿读取或输出令牌或设备码。',
    selected.includes('planner') && (hasPlannerFlow(bootstrap) ? 'Planner 需要登录并绑定成员后自助开通。' : 'Planner 需要管理员授权。'),
    verifier && `运行前请检查 Docker Compose v2（2.17+）和至少 ${SITE.verifierRequirements.minMemoryGiB} GiB 的 Lean 预算，先征得我同意再启动容器。`,
    verifier && (autoUpgrade
      ? '自动更新需由 Watchtower 管理 Docker，执行前请再次向我确认该权限。'
      : '仅使用固定镜像，不得开启自动更新。'),
    assistant && '按安装器输出为当前助手配置 MCP，保留其他服务。在此助手中只读检查 initialize 和 tools/list。',
    verifier && '检查容器健康状态及验证服务的 ready 回执。',
    '若参数不受支持请停止。逐项报告成功、未授权和待检查的项目，不要领取或提交任务。',
  ].filter(Boolean).join('\n'), [current, selected, command, bootstrap, verifier, autoUpgrade, assistant]);

  const choosePlatform = (next: Platform) => {
    if (platform !== next) setAutoUpgradeFor(null);
    setPlatform(next);
    setConfirmedPlatform(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = PLATFORMS.findIndex((item) => item.id === platform);
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % PLATFORMS.length;
        break;
      case 'ArrowLeft':
        next = (index - 1 + PLATFORMS.length) % PLATFORMS.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = PLATFORMS.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    choosePlatform(PLATFORMS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <section id="quick-start" className="card join-section join-flow" aria-labelledby={`${baseId}-title`} tabIndex={-1}>
      <div className="card-head">
        <h2 id={`${baseId}-title`}>一键接入向导</h2>
        <span className="card-meta">{bootstrapReady && dev ? 'DEV 测试版 · ' : ''}Python 3.11+</span>
      </div>
      {!detected && selected.length > 0 && (
        <div className="join-handoff">
          <div>
            <strong>在电脑上继续</strong>
            <p>在运行助手或节点的电脑上打开链接。只带用途和系统，不含授权信息。</p>
            <a href={handoff}>{handoff}</a>
          </div>
          <CopyButton key={handoff} text={handoff} label="电脑接入链接" />
        </div>
      )}
      {bootstrapReady && (
        <MemberRoles
          platform={platform}
          selected={selected}
          unavailable={unavailable}
          onChange={(roles) => {
            if (!roles.includes('verifier')) setAutoUpgradeFor(null);
            setSelected(roles);
          }}
        />
      )}
      <h3 className="step-title"><span className="step-num">2</span>在哪台电脑上运行？</h3>
      <div ref={tabsRef} className="tabs sliding-tabs join-platforms" role="tablist" aria-label="操作系统" onKeyDown={onKeyDown}>
        <span className="sliding-indicator" aria-hidden="true" />
        {PLATFORMS.map((item, index) => (
          <button
            key={item.id}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${baseId}-tab-${item.id}`}
            aria-selected={item.id === platform && confirmedPlatform}
            aria-controls={`${baseId}-panel`}
            tabIndex={item.id === platform ? 0 : -1}
            onClick={() => choosePlatform(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        className="tab-panel"
        role="tabpanel"
        id={`${baseId}-panel`}
        aria-labelledby={`${baseId}-tab-${platform}`}
      >
        {confirmedPlatform && verifier && canInstallVerifier && (
          <div className="join-permissions">
            <p>
              安装器将启动 Docker 容器，首次拉取镜像约数 GB。需 Compose v2（2.17+），Lean 内存预算建议至少 {SITE.verifierRequirements.minMemoryGiB} GiB。
              使用安装器输出的 Compose <code>down</code> 命令停用。<a href="#verifier">查看节点要求</a>
            </p>
            {dev ? <strong>预发环境只使用固定镜像。</strong> : (
              <label className="role-option" data-checked={autoUpgrade}>
                <input
                  type="checkbox"
                  role="switch"
                  aria-checked={autoUpgrade}
                  aria-describedby={`${baseId}-upgrade`}
                  checked={autoUpgrade}
                  onChange={(event) => setAutoUpgradeFor(event.target.checked ? bootstrap : null)}
                />
                <span className="role-option-body">
                  <span className="role-option-name">开启验证节点自动更新</span>
                  <span id={`${baseId}-upgrade`} className="role-option-desc">
                    关闭时固定版本，重跑安装命令手动更新。开启后，Watchtower 会挂载 <code>/var/run/docker.sock</code>，
                    获得相当于主机 root 的 Docker 管理权限。
                  </span>
                </span>
              </label>
            )}
          </div>
        )}
        {blocked ? (
          <div className="join-issue">
            <p role="status">{blocked}</p>
            {!loading && (problem || selected.some((id) => unavailable[id])) && (
              <button type="button" className="button button-ghost" onClick={() => void retry()}>重新检查站点</button>
            )}
          </div>
        ) : (
          <>
            <div className="join-instructions">
              <p><strong>打开输入命令的窗口。</strong>{current.openTerminal}</p>
              <p><strong>复制、粘贴并运行。</strong>请先核对安装来源和角色，再按回车。</p>
            </div>
            <div className="command">
              <span className="prompt" aria-hidden="true">{platform === 'windows' ? 'PS>' : '$'}</span>
              <InstallCommand command={command} />
              <CopyButton key={`${scripts}:${selected.join(',')}:${autoUpgrade}`} text={command} label="安装命令" />
            </div>
            <section className="join-ask" aria-label="AI 代装提示词">
              <details>
                <summary>让本机 AI 助手代装 · 预览提示词</summary>
                <pre className="join-prompt-preview">{prompt}</pre>
              </details>
              <CopyButton key={prompt} text={prompt} label="AI 代装提示词" />
            </section>
            <p className="hint">
              {dev ? '预发环境使用独立安装目录和身份授权。' : ''}
              命令按支持角色参数的安装器生成。旧版如提示参数无效，请停止并向维护者索取兼容版本。
            </p>
            <h3 className="step-title"><span className="step-num">3</span>完成 GitHub 设备授权</h3>
            <p>如有提示，请本人在 GitHub 输入终端显示的一次性设备码。已有有效凭据时可跳过授权，无需复制个人令牌。</p>
            {bootstrap.github_username && !bootstrap.github_bound && (
              <p className="hint">你已登录 GitHub，本站尚未确认成员身份。请先向管理员核实成员权限。</p>
            )}
            <ConnectionCheck roles={selected} assistant={assistant} verifier={verifier} />
          </>
        )}
      </div>
      <p className="hint join-reference">
        <a href={ONBOARDING_DOC_URL} target="_blank" rel="noreferrer">成员接入文档 ↗</a>
        <a href={VERIFIER_GUIDE} target="_blank" rel="noreferrer">客户端与验证节点文档 ↗</a>
        <a href="#community">社群与帮助</a>
      </p>
    </section>
  );
});
