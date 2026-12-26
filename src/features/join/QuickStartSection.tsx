/* Section 1 — One-click quick-start wizard (v3+ installer). */

import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { SITE } from '@/config/site';
import { InstallCommand } from '@/components/InstallCommand';
import { CopyButton } from '@/components/ui';
import { useSession } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { MemberRoles } from './MemberRoles';
import {
  PLATFORMS,
  detectPlatform,
  installCommand,
  type installerChannel,
  type Platform,
} from './install';

interface QuickStartProps {
  channel: ReturnType<typeof installerChannel>;
  v3: boolean;
  canInstallVerifier: boolean;
}

export function QuickStartSection({ channel, v3, canInstallVerifier }: QuickStartProps) {
  const { bootstrap, bootstrapReady } = useSession();
  const [platform, setPlatform] = useState<Platform>(detectPlatform);
  const tabsRef = useSlidingIndicator<HTMLDivElement>(platform);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const baseId = useId();

  const [selected, setSelected] = useState(['prover']);
  const [autoUpgrade, setAutoUpgrade] = useState(true);
  const { scripts: origin, dev } = channel;

  const canAutoUpgrade = canInstallVerifier && !dev;
  const autoUpgradeEnabled = canAutoUpgrade && autoUpgrade;
  const verifierSelected = selected.includes('verifier');
  const verifierCommandOpts =
    canAutoUpgrade && verifierSelected
      ? ({ autoUpgrade: autoUpgradeEnabled ? 'enable' : 'disable' } as const)
      : undefined;
  const command = bootstrapReady && origin
    ? installCommand(platform, origin, verifierCommandOpts)
    : null;
  const promptAutoUpgrade = autoUpgradeEnabled && verifierSelected;
  const promptCommand = command;
  const current = PLATFORMS.find((item) => item.id === platform) ?? PLATFORMS[0];
  const authorization = bootstrap.github_enabled
    ? '在 GitHub 输入终端显示的一次性设备码'
    : '按安装器提示完成凭据配置';
  const prompt = [
    `请帮我接入 ProofMesh，身份为 ${selected.join('+')}，使用 Host 返回的成员 ID。`,
    `使用安装命令 ${promptCommand}。`,
    `由我本人${authorization}。Planner 需要管理员授权。`,
    verifierSelected
      ? `请先确认站点已启用独立草稿服务，检查 Docker 和 Compose v2（至少 2.17）。安装后核对 Lean 内存预算至少为 ${SITE.verifierRequirements.minMemoryGiB} GiB，并确认草稿自检通过。`
      : '',
    promptAutoUpgrade
      ? '我已确认开启 Verifier 自动更新（默认开启，受限 Watchtower 挂载 /var/run/docker.sock，仅每小时轮询更新本验证节点并配合 780s 排空）。'
      : verifierSelected && canAutoUpgrade
        ? '我已选择关闭 Verifier 自动更新，使用固定不可变镜像版本。'
        : '',
    selected.some((role) => role !== 'verifier') ? '按安装器输出配置 MCP，保留现有服务。' : '仅选 Verifier 无需 MCP。',
    '请勿读取或输出令牌。验证连接后汇报结果，暂不领取任务。',
  ].join('');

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
            {v3 ? '终端中可按编号多选身份。只接入 Verifier 无需 MCP。' : '适用于 Prover / Planner / Researcher 成员。运行后自动校验客户端完整性并启动配置向导。'}
          </p>
        </div>
        <span className="card-meta">Python 3.11+</span>
      </div>

      {bootstrapReady && dev && <p className="hint">DEV 测试版 · 仅连接预发站，使用独立的安装目录和身份授权。</p>}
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
          {command ? (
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

      {canAutoUpgrade && (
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
              <span className="role-option-name">开启验证节点自动更新（默认开启 · Watchtower）</span>
              <span className="role-option-desc">
                稳定通道安装 Verifier 默认开启自动更新，跟踪官方稳定浮动标签{' '}
                <code className="code-inline">participant-v3</code>。勾选下方 Verifier 后将附加{' '}
                <code className="code-inline">{platform === 'windows' ? '-AutoUpgrade' : '--auto-upgrade'}</code>
                ；取消勾选则切回固定版本（附加{' '}
                <code className="code-inline">{platform === 'windows' ? '-NoAutoUpgrade' : '--no-auto-upgrade'}</code>
                ）。
              </span>
            </span>
          </label>
          {autoUpgradeEnabled ? (
            <p className="verifier-callout auto-upgrade-notice" role="note">
              开启自动更新将额外启动受限的 Watchtower 容器并挂载{' '}
              <code className="code-inline">/var/run/docker.sock</code>
              （具备等同宿主机 root 级别的 Docker 容器管理权限）；仅按每小时轮询更新当前 Verifier 容器并配合{' '}
              <strong>780s</strong> 优雅排空。随时可将启用参数{' '}
              <code className="code-inline">{platform === 'windows' ? '-AutoUpgrade' : '--auto-upgrade'}</code>{' '}
              替换为关闭参数{' '}
              <code className="code-inline">{platform === 'windows' ? '-NoAutoUpgrade' : '--no-auto-upgrade'}</code>{' '}
              关闭并切回固定版本（二者互斥）。
            </p>
          ) : (
            <p className="verifier-callout auto-upgrade-notice" role="note">
              已选择关闭自动更新（固定不可变镜像版本）。安装 Verifier 时请勾选下方 Verifier 身份，或显式传入{' '}
              <code className="code-inline">{platform === 'windows' ? '-NoAutoUpgrade' : '--no-auto-upgrade'}</code>。
            </p>
          )}
        </div>
      )}

      <p className="hint" style={{ marginTop: 14 }}>
        {current.hint}安装器会先校验客户端制品的 SHA-256。校验通过后，请{authorization}。
        {bootstrap.github_enabled && '安装器会自动保存凭据，无需复制个人令牌。'}
        {platform === 'windows' && !(canAutoUpgrade && verifierSelected)
          ? ' 若 PowerShell 拦截管道执行，可改用 & ([scriptblock]::Create((irm <脚本地址>)))。'
          : ''}
      </p>

      <p className="hint">
        从 v2 / v3 升级的老成员请重新运行上方安装命令更新至最新客户端并重新授权（旧客户端与旧设备令牌在 v4 已停用）；Codex / Claude Code 等客户端请按安装器输出通过新版 client.pyz 的 stdio 桥接接入。
      </p>

      {v3 && command && (
        <div className="stack">
          <p className="hint">
            Researcher 与 Prover 共用连接。Verifier 使用 Docker Compose v2，Lean 自检通过后可接其他成员的共享草稿。
            开放派单课题的草稿源码可能在其他成员设备上编译。志愿者节点的自检通过不授予正式验证权限。
          </p>
          <MemberRoles selected={selected} onChange={setSelected} remoteVerifier={canInstallVerifier} />
          {selected.length > 0 && (
            <>
              <p className="hint">{prompt}</p>
              <CopyButton text={prompt} label="开工提示词" />
            </>
          )}
        </div>
      )}
    </section>
  );
}
