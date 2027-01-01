/* Section 1 — First-time onboarding quick-start wizard (v3+ installer). */

import { memo, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { SITE } from '@/config/site';
import { hasPlannerFlow } from '@/api/config';
import { InstallCommand } from '@/components/InstallCommand';
import { CopyButton } from '@/components/ui';
import { useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { MemberRoles } from './MemberRoles';
import {
  PLATFORMS,
  detectPlatform,
  installCommand,
  type installerChannel,
  type InstallRole,
  type Platform,
} from '@/core/install';

const ONBOARDING_DOC_URL = 'https://github.com/ProofMesh-org/ProofMesh/blob/main/docs/MEMBER_ONBOARDING.md';
const CLIENT_DOC_URL = 'https://github.com/ProofMesh-org/proofmesh-client#独立验证节点verifier';

interface QuickStartProps {
  channel: ReturnType<typeof installerChannel>;
  v3: boolean;
  canInstallVerifier: boolean;
}

export const QuickStartSection = memo(function QuickStartSection({ channel, v3, canInstallVerifier }: QuickStartProps) {
  const { bootstrap, bootstrapReady } = useSessionAccess();
  const [platform, setPlatform] = useState<Platform>(detectPlatform);
  const tabsRef = useSlidingIndicator<HTMLDivElement>(platform);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const baseId = useId();

  const [selected, setSelected] = useState<InstallRole[]>(['prover']);
  const [autoUpgrade, setAutoUpgrade] = useState(true);
  const { scripts: origin, dev } = channel;

  const canAutoUpgrade = canInstallVerifier && !dev;
  const autoUpgradeEnabled = canAutoUpgrade && autoUpgrade;
  const verifierSelected = selected.includes('verifier');
  const command = useMemo(() => {
    if (!bootstrapReady || !origin) return null;
    const verifierOpts =
      canAutoUpgrade && verifierSelected
        ? ({ autoUpgrade: autoUpgradeEnabled ? 'enable' : 'disable' } as const)
        : undefined;
    return installCommand(platform, origin, { roles: selected, ...verifierOpts });
  }, [bootstrapReady, origin, canAutoUpgrade, verifierSelected, autoUpgradeEnabled, platform, selected]);
  const promptAutoUpgrade = autoUpgradeEnabled && verifierSelected;
  const current = PLATFORMS.find((item) => item.id === platform) ?? PLATFORMS[0];
  const authorization = bootstrap.github_enabled
    ? '完成 GitHub 设备授权（在浏览器输入终端显示的一次性设备码）'
    : '按安装器提示完成凭据配置';

  const prompt = useMemo(
    () =>
      [
        `请帮我接入 ProofMesh，参与身份为 ${selected.join('+')}，使用 Host 返回的成员 ID。`,
        `使用安装命令 ${command}。`,
        `授权步骤由我本人${authorization}。`,
        selected.includes('planner')
          ? (hasPlannerFlow(bootstrap) ? '未开通 Planner 时，请提醒我前往个人中心申请。' : 'Planner 角色需管理员授权。')
          : '',
        verifierSelected
          ? `请先检查 Docker 与 Compose v2（2.17+），安装后核对 Lean 内存预算至少为 ${SITE.verifierRequirements.minMemoryGiB} GiB，并确认草稿自检通过。`
          : '',
        promptAutoUpgrade
          ? '我已确认开启 Verifier 自动更新（默认开启）。'
          : verifierSelected && canAutoUpgrade
            ? '我已选择关闭 Verifier 自动更新，使用固定镜像版本。'
            : '',
        selected.some((role) => role !== 'verifier')
          ? '按安装器输出为当前 AI 客户端配置 MCP，保留现有服务。'
          : '仅选 Verifier 无需配置 MCP。',
        '请勿读取或打印任何令牌。连接验证通过后向我汇报结果，暂不领取任务。',
      ].join(''),
    [selected, command, authorization, bootstrap, verifierSelected, promptAutoUpgrade, canAutoUpgrade],
  );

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
    setPlatform(PLATFORMS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <section
      id="quick-start"
      className="card join-section"
      aria-labelledby={`${baseId}-title`}
      tabIndex={-1}
    >
      <div className="card-head">
        <div>
          <h2 id={`${baseId}-title`}>一键接入向导</h2>
          <p className="section-intro">
            先勾选参与身份（可多选），再按四步接入：打开终端、复制粘贴运行安装命令、完成授权并确认上线。
          </p>
        </div>
        <span className="card-meta">Python 3.11+</span>
      </div>

      {bootstrapReady && dev && <p className="hint">DEV 测试版 · 仅连接预发站，使用独立的安装目录和身份授权。</p>}
      {v3 && origin && (
        <MemberRoles selected={selected} onChange={setSelected} remoteVerifier={canInstallVerifier} platform={platform} />
      )}
      {canAutoUpgrade && verifierSelected && (
        <div className="auto-upgrade-box">
          <label className="role-option" data-checked={autoUpgradeEnabled}>
            <input
              type="checkbox"
              role="switch"
              aria-checked={autoUpgradeEnabled}
              checked={autoUpgradeEnabled}
              onChange={(event) => setAutoUpgrade(event.target.checked)}
            />
            <span className="role-option-body">
              <span className="role-option-name">开启验证节点自动更新（默认开启）</span>
              <span className="role-option-desc">
                开启时将附加{' '}
                <code className="code-inline">{platform === 'windows' ? '-AutoUpgrade' : '--auto-upgrade'}</code>
                ；取消勾选则固定镜像版本并附加{' '}
                <code className="code-inline">{platform === 'windows' ? '-NoAutoUpgrade' : '--no-auto-upgrade'}</code>
                。自动更新机制与权限说明见{' '}
                <a href={CLIENT_DOC_URL} target="_blank" rel="noreferrer">验证节点文档 ↗</a>。
              </span>
            </span>
          </label>
        </div>
      )}
      <div ref={tabsRef} className="tabs sliding-tabs" role="tablist" aria-label="操作系统" onKeyDown={onKeyDown}>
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
            aria-selected={item.id === platform}
            aria-controls={`${baseId}-panel`}
            tabIndex={item.id === platform ? 0 : -1}
            onClick={() => setPlatform(item.id)}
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
        <div className="command">
          <span className="prompt" aria-hidden="true">
            {platform === 'windows' ? 'PS>' : '$'}
          </span>
          {command && !selected.length ? (
            <span role="status">请选择至少一个身份以生成安装命令。</span>
          ) : command ? (
            <>
              <InstallCommand command={command} />
              <CopyButton text={command} label="安装命令" />
            </>
          ) : bootstrapReady ? (
            <span role="status">站点未提供有效安装地址，请联系维护者。</span>
          ) : (
            <span className="skeleton-line" role="status">
              <span className="sr-only">正在读取安装地址</span>
            </span>
          )}
        </div>
      </div>

      <ol className="step-list" style={{ marginTop: 18 }}>
        <li className="step-item">
          <h3 className="step-title"><span className="step-num">1</span>打开输入命令的窗口</h3>
          <p>{current.openTerminal}</p>
        </li>
        <li className="step-item">
          <h3 className="step-title"><span className="step-num">2</span>复制、粘贴并运行</h3>
          <p>
            点击上方「复制安装命令」，在终端窗口中粘贴并按回车运行。
            {platform === 'windows' && !(canAutoUpgrade && verifierSelected)
              ? '（若 PowerShell 提示拦截管道执行，请参考下方成员接入文档中的替代命令。）'
              : ''}
          </p>
        </li>
        <li className="step-item">
          <h3 className="step-title">
            <span className="step-num">3</span>
            {bootstrap.github_enabled ? '完成 GitHub 设备授权' : '完成凭据配置'}
          </h3>
          <p>
            安装命令将使用上方选定的身份（仅选 Verifier 无需配置 MCP）。请按终端提示{authorization}。
            {bootstrap.github_enabled ? '安装器会自动保存凭据，无需复制个人令牌。' : ''}
          </p>
        </li>
        <li className="step-item">
          <h3 className="step-title"><span className="step-num">4</span>确认接入成功</h3>
          <p>
            终端显示连接或自检通过后，前往{' '}
            <Link to="/account">个人中心</Link> 查看已签发令牌与在线 Agent 状态，或在{' '}
            <Link to="/monitor">集群监控</Link> 确认上线，然后即可进入{' '}
            <Link to="/workbench">工作台</Link> 参与协作。
          </p>
        </li>
      </ol>

      {v3 && command && (
        <section className="stack join-ai-prompt-box" aria-label="AI 代装提示词">
          <div>
            <h3>让 AI 助手代为安装（AI 代装提示词）</h3>
            <p className="hint">
              在上方勾选身份，复制下方提示词发给 Claude Code、Codex、Cursor 等 AI 编程助手即可代为运行安装与配置；授权确认仍由你本人完成。
            </p>
          </div>
          {selected.length > 0 && (
            <div className="stack" data-gap="xs">
              <pre className="join-prompt-preview">{prompt}</pre>
              <div>
                <CopyButton text={prompt} label="AI 代装提示词" />
              </div>
            </div>
          )}
        </section>
      )}

      <p className="hint" style={{ marginTop: 14 }}>
        安装包完整性校验、自动更新机制与旧版客户端升级等实现细节，请查阅{' '}
        <a href={ONBOARDING_DOC_URL} target="_blank" rel="noreferrer">成员接入文档 ↗</a>{' '}
        与{' '}
        <a href={CLIENT_DOC_URL} target="_blank" rel="noreferrer">客户端与验证节点文档 ↗</a>。
      </p>
    </section>
  );
});
