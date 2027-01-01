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
    <section id="verifier" className="card join-section" tabIndex={-1} aria-labelledby={`${baseId}-title`}>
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
              ? '在上方选择 Verifier，也可同时选择其他身份，然后运行生成的安装命令。'
              : '确认支持后，请使用目标站点的 v3 安装器接入。'}
            {githubEnabled ? '完成 GitHub 设备授权后' : '按安装器提示完成凭据配置后'}，安装器会复用或申请个人 <code className="code-inline">draft_verifier</code> 凭据，
            自动启动参与者容器并等待 Lean 自检。无需手动复制或粘贴令牌。
          </p>
        </li>
        <li className="step-item">
          <h3 className="step-title"><span className="step-num">3</span>更新方式与技术说明</h3>
          {dev ? (
            <p>
              当前预发通道仅支持固定镜像版本，更新时重新运行上方安装命令即可。
            </p>
          ) : (
            <p>
              稳定通道默认开启自动更新（可传入{' '}
              <code className="code-inline">--auto-upgrade</code> /{' '}
              <code className="code-inline">-AutoUpgrade</code>，或传入{' '}
              <code className="code-inline">--no-auto-upgrade</code> /{' '}
              <code className="code-inline">-NoAutoUpgrade</code> 切回固定镜像版本）。
              自动更新实现机制、容器权限说明与排空策略详见{' '}
              <a href={VERIFIER_GUIDE} target="_blank" rel="noreferrer">独立验证节点文档 ↗</a>。
            </p>
          )}
        </li>
      </ol>
    </section>
  );
}
