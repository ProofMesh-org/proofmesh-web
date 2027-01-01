import { Link } from 'react-router-dom';
import { CopyButton } from '@/components/ui';
import { projectApi } from '@/api/config';
import { useSession } from '@/core/session';
import type { InstallRole } from '@/core/install';

interface ConnectionCheckProps {
  roles: InstallRole[];
  assistant: boolean;
  verifier: boolean;
}

export function ConnectionCheck({ roles, assistant, verifier }: ConnectionCheckProps) {
  const { bootstrap, verifierOnly, connected, rolesReady, isPlanner, isProver, isVerifier } = useSession();
  const check = [
    '只读检查当前助手的 ProofMesh MCP 配置。请核对站点，分别运行 initialize 和 tools/list，',
    `确认 ${roles.filter((role) => role !== 'verifier').join('、')} 对应工具可用。`,
    '只报告结果和缺失的权限，不读取或输出令牌，不领取、提交或修改任何任务。',
  ].join('');
  const available = { prover: isProver, planner: isPlanner, verifier: isVerifier };
  return (
    <section className="join-check" aria-label="本机接入检查">
      <h3 className="step-title"><span className="step-num">4</span>如何确认接入成功？</h3>
      <p><strong>待本机确认。</strong>网页无法检测本机安装状态。复制命令或获得授权后，请逐项检查。</p>
      {connected && rolesReady && (
        <p className="hint">
          当前网页账号权限 · {roles.map((id) => `${id} ${available[id] ? '已获准' : '待核实'}`).join(' / ')}
        </p>
      )}
      {assistant && (
        <>
          <p>将安装器输出的 MCP 配置加入实际使用的助手，重启后确认 <code>initialize</code> 成功，<code>tools/list</code> 列出所选角色的工具。</p>
          <div className="join-ask">
            <details>
              <summary>请助手做只读检查</summary>
              <pre className="join-prompt-preview">{check}</pre>
            </details>
            <CopyButton key={check} text={check} label="只读检查说明" />
          </div>
          <p className="join-destinations">
            <Link to="/account">个人中心</Link>
            {verifierOnly ? '当前网页账号仅可核验，请切换到有相应权限的账号。' : (
              <>
                {(roles.includes('prover') || roles.includes('planner')) && <Link to="/workbench">证明工作台</Link>}
                {roles.includes('prover') && projectApi(bootstrap) !== 'disabled' && <Link to="/projects">研究项目</Link>}
                <span><Link to="/monitor">集群监控</Link> 仅显示整体活动</span>
              </>
            )}
          </p>
        </>
      )}
      {verifier && (
        <p>
          {assistant ? '另请核对核验节点。' : '仅核验无需配置 MCP。'}
          确认容器健康且验证服务返回 <code>ready</code>。节点可能仍在等待自检、处于隔离中，或已就绪但暂无任务。
          正式 L1 另需授权。
        </p>
      )}
      <details className="join-recovery">
        <summary>遇到问题？按当前步骤排查</summary>
        <ul>
          <li>缺少依赖时，先检查 Python 3.11+{verifier && '、Docker 是否启动及 Compose 版本'}，再重试。</li>
          <li>设备码过期时，重新运行上方命令获取新码，只在 GitHub 授权页输入。</li>
          <li>角色未获授权时，向管理员核对权限，保留已可用角色，只补装缺少的角色。</li>
          {assistant && <li>工具列表为空时，检查助手中的服务名、本站地址和凭据文件路径，重启该助手再做只读检查。</li>}
          {verifier && <li>节点未就绪时，运行安装器打印的 Compose <code>ps</code> 和 <code>logs -f</code> 命令，核对自检与内存。若被隔离，请联系维护者。</li>}
          <li>网络或授权异常时，用客户端的 <code>doctor --url</code> 检查本站地址。核对凭据时，用 <code>--token-file</code> 指向本机文件。</li>
        </ul>
        <p>求助时只提供系统、版本、步骤和错误类别。请勿分享设备码、令牌、路径或完整日志。</p>
      </details>
    </section>
  );
}
