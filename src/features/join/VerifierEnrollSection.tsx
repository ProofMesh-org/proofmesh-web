import { useId } from 'react';
import { SITE } from '@/config/site';

const VERIFIER_GUIDE = 'https://github.com/ProofMesh-org/proofmesh-client#独立验证节点verifier';

interface VerifierEnrollProps {
  canInstall: boolean;
  dev?: boolean;
  githubEnabled: boolean;
}

export function VerifierEnrollSection({ canInstall, dev = false, githubEnabled }: VerifierEnrollProps) {
  const baseId = useId();
  const { toolchainLabel, minMemoryGiB } = SITE.verifierRequirements;
  const minMemoryMiB = minMemoryGiB * 1024;
  return (
    <section id="verifier" className="card join-section" aria-labelledby={`${baseId}-title`}>
      <h2 id={`${baseId}-title`}>独立 Verifier 节点</h2>
      <p className="section-intro">
        志愿者节点只检查不受信任的草稿，不签署或提交证明。正式可信验证由独立的{' '}
        <code className="code-inline">pm-verifier-server</code> 承担。
      </p>
      {!canInstall && (
        <p className="verifier-callout">
          请先向维护者确认目标站点已启用 v3 安装器和独立草稿服务。确认前请勿使用上方命令安装 Verifier。
          <a href={VERIFIER_GUIDE} target="_blank" rel="noreferrer">查看官方独立验证节点说明</a>
        </p>
      )}
      <ol className="step-list">
        <li className="step-item">
          <h3 className="step-title"><span className="step-num">1</span>准备环境</h3>
          <p>
            确认目标站点使用 HTTPS 并已启用独立草稿服务。启动 Docker，确保当前用户可以运行 Docker Compose v2（2.17 或更高版本）。
            镜像包含 {toolchainLabel}。请核对容器的 Lean 内存预算
            （<code className="code-inline">PM_VERIFY_LEAN_MEMORY_MB</code>），至少需要{' '}
            <strong>{minMemoryGiB} GiB（{minMemoryMiB} MiB）</strong>。
            若安装器提供的预算偏低，Mathlib 验证可能报告基础设施故障（<code className="code-inline">infra_fault</code>），请联系站点维护者调整。
          </p>
        </li>
        <li className="step-item">
          <h3 className="step-title"><span className="step-num">2</span>授权并启动</h3>
          <p>
            {canInstall
              ? '运行上方的一键安装命令，在终端选择 4（Verifier），也可同时选择其他身份。'
              : '确认支持后，请使用目标站点的 v3 安装器接入。'}
            {githubEnabled ? '完成 GitHub 设备授权后' : '按安装器提示完成凭据配置后'}，安装器会复用或申请个人 <code className="code-inline">draft_verifier</code> 凭据，
            自动启动参与者容器并等待 Lean 自检。无需手动复制或粘贴令牌。
          </p>
        </li>
        <li className="step-item">
          <h3 className="step-title"><span className="step-num">3</span>自动更新（默认开启）</h3>
          {dev ? (
            <p>
              当前预发通道仅支持固定镜像版本，不支持启用 Watchtower 自动更新；更新时重新运行上方安装命令即可。
            </p>
          ) : (
            <p>
              稳定通道默认启用自动更新（也可显式传入{' '}
              <code className="code-inline">--auto-upgrade</code> / Windows PowerShell{' '}
              <code className="code-inline">-AutoUpgrade</code>）。启用后会额外启动受限的 Watchtower 容器并挂载{' '}
              <code className="code-inline">/var/run/docker.sock</code>，按项目作用域每小时检查{' '}
              <code className="code-inline">participant-v3</code> 稳定标签并配合 <strong>780s</strong> 优雅排空升级，不会擅自拉起已手动停止的容器。
              如需使用固定不可变镜像手动升级，可在上方一键接入中关闭开关，或传入{' '}
              <code className="code-inline">--no-auto-upgrade</code> /{' '}
              <code className="code-inline">-NoAutoUpgrade</code> 移除 Watchtower 并切回固定版本（二者互斥）。
            </p>
          )}
        </li>
      </ol>
    </section>
  );
}
