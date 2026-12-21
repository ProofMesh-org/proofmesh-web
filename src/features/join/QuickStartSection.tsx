/* Section 1 — One-click quick-start wizard + client artifact manifest. */

import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { paths } from '@/api/endpoints';
import type { ClientBundleManifest } from '@/api/types';
import { CopyButton } from '@/components/CopyButton';
import { InstallCommand } from '@/components/InstallCommand';
import { Badge } from '@/components/ui';
import { MemberRoles } from './MemberRoles';
import { formatInteger } from '@/core/format';
import type { QueryResult } from '@/core/hooks';
import { isSimplifiedAuth, useSession } from '@/core/session';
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
}

export function QuickStartSection({ channel, bundleQuery, v3 }: QuickStartProps) {
  const { bootstrap, bootstrapReady } = useSession();
  const simplified = isSimplifiedAuth(bootstrap);
  const [platform, setPlatform] = useState<Platform>(detectPlatform);
  const tabsRef = useSlidingIndicator<HTMLDivElement>(platform);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const baseId = useId();

  const [selected, setSelected] = useState(['prover']);
  const { scripts: origin, dev, external } = channel;

  const command = bootstrapReady && origin ? installCommand(platform, origin) : null;
  const current = PLATFORMS.find((item) => item.id === platform) ?? PLATFORMS[0];
  const bundle = extractBundleInfo(bundleQuery.data);
  const prompt = [
    `请帮我接入 ProofMesh，身份为 ${selected.join('+')}，使用 Host 返回的成员 ID。`,
    `使用安装命令 ${command}。`,
    bootstrap.github_enabled
      ? simplified
        ? '由我本人先在网页端登录 GitHub 并在 /account/tokens 签发 pmt_ 个人访问令牌（PAT），再配置本机凭据。'
        : '由我本人完成 GitHub 授权，新增 Planner 时由我私下填写高级邀请码。'
      : '由我本人完成凭据配置。',
    selected.includes('verifier') ? '请让我选择 Docker 或自有环境。' : '',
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

      <p className="hint" style={{ marginTop: 14 }}>
        {current.hint}
        {simplified
          ? '安装器会先校验客户端制品的 SHA-256，再引导配置凭据（支持在个人中心签发 pmt_ 个人访问令牌）并按角色注册 Agent 客户端。'
          : '安装器会先校验客户端制品的 SHA-256，再引导完成 GitHub 设备授权并按角色注册 Agent 客户端。'}
      </p>

      {v3 && command && (
        <div className="stack">
          <p className="hint">
            Researcher 与 Prover 共用连接。Docker 通过自检后可接其他成员的共享草稿，自有环境默认只接本人草稿。
            开放派单课题的草稿源码可能在其他成员设备上编译。正式验证需管理员手动授予可信算力。
          </p>
          <MemberRoles selected={selected} onChange={setSelected} remoteVerifier={bootstrap.remote_verifier !== false} />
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
          {bundleQuery.loading && !bundleQuery.data ? (
            <Badge tone="muted">读取中…</Badge>
          ) : bundleQuery.data ? (
            <Badge tone="flesh">
              {bundle.version ? `v${bundle.version}` : '已托管'}
            </Badge>
          ) : (
            <Badge tone="muted">当前 Host 未托管制品清单</Badge>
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
