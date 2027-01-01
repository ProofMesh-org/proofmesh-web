import { useId } from 'react';
import { SITE } from '@/config/site';

export const VERIFIER_GUIDE = 'https://github.com/ProofMesh-org/proofmesh-client#独立验证节点';

interface VerifierEnrollProps {
  canInstall: boolean;
  loading: boolean;
  dev: boolean;
  githubEnabled: boolean;
}

export function VerifierEnrollSection({ canInstall, loading, dev, githubEnabled }: VerifierEnrollProps) {
  const baseId = useId();
  const { toolchainLabel, minMemoryGiB } = SITE.verifierRequirements;
  return (
    <section id="verifier" className="card join-section" aria-labelledby={`${baseId}-title`} tabIndex={-1}>
      <h2 id={`${baseId}-title`}>独立 Verifier 节点</h2>
      <p className="section-intro">
        默认检查不受信任的草稿，不签署或提交证明。管理员另行授权且自检通过后，节点才可接正式 L1 核验。
        能否接单以本站验证服务（<code>pm-verifier-server</code>）回执为准。
      </p>
      {!loading && !canInstall && (
        <p className="verifier-callout">
          暂不能从这里安装核验节点。请向维护者核对本站的安装包、设备授权和独立核验服务。
        </p>
      )}
      <ol className="step-list join-node-steps">
        <li className="step-item">
          <h3 className="step-title">准备环境</h3>
          <p>
            站点须使用 HTTPS。启动 Docker，检查 Docker Compose v2（2.17 或以上）。
            首次下载 {toolchainLabel} 镜像约数 GB。Lean 预算
            （<code>PM_VERIFY_LEAN_MEMORY_MB</code>）建议至少 <strong>{minMemoryGiB} GiB</strong>（{minMemoryGiB * 1024} MiB）。
            内存不足出现 <code>infra_fault</code> 时，请联系维护者调整资源。
          </p>
        </li>
        <li className="step-item">
          <h3 className="step-title">授权与停用</h3>
          <p>
            {canInstall && <>在<a href="#quick-start">向导</a>选择 Verifier。执行前请核对更新方式。</>}
            {githubEnabled ? '完成 GitHub 设备授权后' : '按安装器提示完成凭据配置后'}，安装器会复用或申请个人 <code>draft_verifier</code> 凭据，自动启动参与者容器并等待 Lean 自检。无需手动复制或粘贴令牌。
            查看状态或停用时，使用安装结束时打印的本项目 Compose <code>ps</code> 或 <code>down</code> 命令。
          </p>
        </li>
        <li className="step-item">
          <h3 className="step-title">更新方式与技术说明</h3>
          <p>
            {dev ? '当前预发通道仅支持固定镜像版本，更新时请重新运行安装命令。' : (
              <>
                向导默认固定版本（<code>--no-auto-upgrade</code> / <code>-NoAutoUpgrade</code>），重跑命令手动升级。
                启用自动更新（<code>--auto-upgrade</code> / <code>-AutoUpgrade</code>）会给 Watchtower 主机 Docker 管理权限。
                旧安装器出现 [Y/n] 时，输入 n 关闭，直接回车可能启用。
              </>
            )}
            <a href={VERIFIER_GUIDE} target="_blank" rel="noreferrer">独立验证节点文档 ↗</a>
          </p>
        </li>
      </ol>
    </section>
  );
}
