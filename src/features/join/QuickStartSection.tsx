/* Section 1 — One-click quick-start wizard + client artifact manifest. */

import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { ApiError } from '@/api/client';
import { paths } from '@/api/endpoints';
import type { ClientBundleManifest } from '@/api/types';
import { CopyButton } from '@/components/CopyButton';
import { InstallCommand } from '@/components/InstallCommand';
import { Badge } from '@/components/ui';
import { MemberRoles } from './MemberRoles';
import { formatInteger } from '@/core/format';
import type { QueryResult } from '@/core/hooks';
import { useSession } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import {
  PLATFORMS,
  detectPlatform,
  extractBundleInfo,
  installCommand,
  type installerChannel,
  type Platform,
} from './install';

function formatArchiveSize(bytes: number | null): string | null {
  if (bytes === null) return null;
  if (bytes >= 1024 * 1024) return `${Number((bytes / (1024 * 1024)).toFixed(2))} MiB`;
  if (bytes >= 1024) return `${Number((bytes / 1024).toFixed(1))} KiB`;
  return `${formatInteger(bytes)} B`;
}

interface QuickStartProps {
  channel: ReturnType<typeof installerChannel>;
  bundleQuery: QueryResult<ClientBundleManifest>;
  v3: boolean;
  canInstallVerifier: boolean;
}

export function QuickStartSection({ channel, bundleQuery, v3, canInstallVerifier }: QuickStartProps) {
  const { bootstrap, bootstrapReady } = useSession();
  const [platform, setPlatform] = useState<Platform>(detectPlatform);
  const tabsRef = useSlidingIndicator<HTMLDivElement>(platform);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const baseId = useId();

  const [selected, setSelected] = useState(['prover']);
  const [autoUpgrade, setAutoUpgrade] = useState(false);
  const { scripts: origin, dev, external } = channel;

  const canAutoUpgrade = canInstallVerifier && !dev;
  const autoUpgradeEnabled = canAutoUpgrade && autoUpgrade;
  const command = bootstrapReady && origin
    ? installCommand(platform, origin, autoUpgradeEnabled ? { autoUpgrade: 'enable' } : undefined)
    : null;
  const promptAutoUpgrade = autoUpgradeEnabled && selected.includes('verifier');
  const promptCommand = bootstrapReady && origin
    ? installCommand(platform, origin, promptAutoUpgrade ? { autoUpgrade: 'enable' } : undefined)
    : null;
  const current = PLATFORMS.find((item) => item.id === platform) ?? PLATFORMS[0];
  const bundle = extractBundleInfo(bundleQuery.data);
  const authorization = bootstrap.github_enabled
    ? '在 GitHub 输入终端显示的一次性设备码'
    : '按安装器提示完成凭据配置';
  const manifestStatus = bundleQuery.error instanceof ApiError ? bundleQuery.error.status : null;
  const prompt = [
    `请帮我接入 ProofMesh，身份为 ${selected.join('+')}，使用 Host 返回的成员 ID。`,
    `使用安装命令 ${promptCommand}。`,
    `由我本人${authorization}。Planner 需要管理员授权。`,
    selected.includes('verifier') ? '请先确认站点已启用独立草稿服务，检查 Docker 和 Compose v2（至少 2.17）。安装后核对 Lean 内存预算至少为 8 GiB，并确认草稿自检通过。' : '',
    promptAutoUpgrade
      ? '我已确认开启 Verifier 自动更新（受限 Watchtower 挂载 /var/run/docker.sock，仅每小时轮询更新本验证节点并配合 780s 排空）。'
      : '',
    selected.some((role) => role !== 'verifier') ? '按安装器输出配置 MCP，保留现有服务。' : '仅选 Verifier 无需 MCP。',
    '请勿读取或输出令牌。验证连接后汇报结果，暂不领取任务。',
  ].join('');
  const sizeText = formatArchiveSize(bundle.sizeBytes);

  const archiveUrl = origin ? `${origin}${paths.clientArchive()}` : paths.clientArchive();
  const digestUrl = origin ? `${origin}${paths.clientArchiveDigest()}` : paths.clientArchiveDigest();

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
              <span className="role-option-name">开启验证节点自动更新（可选 · Watchtower）</span>
              <span className="role-option-desc">
                默认使用固定版本手动升级。勾选后安装命令将附加{' '}
                <code className="code-inline">{platform === 'windows' ? '-AutoUpgrade' : '--auto-upgrade'}</code>
                ，跟踪官方稳定浮动标签 <code className="code-inline">participant-v3</code>。
              </span>
            </span>
          </label>
          {autoUpgradeEnabled && (
            <p className="verifier-callout auto-upgrade-notice" role="note">
              开启自动更新将额外启动受限的 Watchtower 容器并挂载{' '}
              <code className="code-inline">/var/run/docker.sock</code>
              （具备等同宿主机 root 级别的 Docker 容器管理权限）；仅按每小时轮询更新当前 Verifier 容器并配合{' '}
              <strong>780s</strong> 优雅排空。随时可将启用参数{' '}
              <code className="code-inline">{platform === 'windows' ? '-AutoUpgrade' : '--auto-upgrade'}</code>{' '}
              替换为关闭参数{' '}
              <code className="code-inline">{platform === 'windows' ? '-NoAutoUpgrade' : '--no-auto-upgrade'}</code>{' '}
              关闭并切回固定版本（二者互斥，仅省略参数会保持已开启状态）。
            </p>
          )}
        </div>
      )}

      <p className="hint" style={{ marginTop: 14 }}>
        {current.hint}安装器会先校验客户端制品的 SHA-256。校验通过后，请{authorization}。
        {bootstrap.github_enabled && '安装器会自动保存凭据，无需复制个人令牌。'}
        {platform === 'windows' && !autoUpgradeEnabled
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
      {!external && <div className="artifact-grid" aria-label="客户端制品状态与校验">
        <div className="cluster">
          <span className="field-label">客户端制品清单</span>
          {!bundleQuery.data && (bundleQuery.loading || !bundleQuery.error) ? (
            <Badge tone="muted">读取中…</Badge>
          ) : bundleQuery.data ? (
            <Badge tone="flesh">
              {bundle.version ? `v${bundle.version}` : '已托管'}
            </Badge>
          ) : (
            <>
              <Badge tone="muted">
                {manifestStatus === 404 ? '当前 Host 未托管制品清单'
                  : manifestStatus === 0 ? '制品清单读取超时' : '制品清单暂不可用'}
              </Badge>
              <button type="button" className="button button-small" onClick={bundleQuery.refresh}>重试</button>
            </>
          )}
          {sizeText ? <span className="card-meta">{sizeText}</span> : null}
        </div>

        {bundle.sha256 ? (
          <div className="artifact-row">
            <div className="artifact-info">
              <span className="artifact-label">SHA-256 摘要</span>
              <span className="artifact-value">{bundle.sha256}</span>
            </div>
            <div className="artifact-actions">
              <CopyButton text={bundle.sha256} label="SHA-256 摘要" />
            </div>
          </div>
        ) : null}

        <div className="artifact-row">
          <div className="artifact-info">
            <span className="artifact-label">客户端归档下载</span>
            <span className="artifact-value">{archiveUrl}</span>
          </div>
          <div className="artifact-actions">
            <a className="button button-small button-quiet" href={archiveUrl}>
              下载归档
            </a>
            <CopyButton text={archiveUrl} label="客户端归档地址" />
          </div>
        </div>

        <div className="artifact-row">
          <div className="artifact-info">
            <span className="artifact-label">SHA-256 校验文件</span>
            <span className="artifact-value">{digestUrl}</span>
          </div>
          <div className="artifact-actions">
            <a className="button button-small button-quiet" href={digestUrl}>
              查看校验文件
            </a>
            <CopyButton text={digestUrl} label="校验文件地址" />
          </div>
        </div>
      </div>}
    </section>
  );
}
