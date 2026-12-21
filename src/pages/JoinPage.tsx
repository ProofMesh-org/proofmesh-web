/* Join page (`/join` and `/join/form`):
 *   1. One-click onboarding wizard & client artifact verification
 *   2. Pure Verifier node enrollment (`proofmesh-client worker enroll` + Docker Compose)
 *   3. Invite code redemption (`#invite`, `?code=...`, `#invite?code=...`)
 *   4. Official QQ community & static feedback / help entries
 */

import { useEffect } from 'react';
import { reads } from '@/api/endpoints';
import { useQuery } from '@/core/hooks';
import { isSimplifiedAuth, useSession } from '@/core/session';
import { installerChannel } from '@/features/join/install';
import { CommunityHelpSection } from '@/features/join/CommunityHelpSection';
import { InviteRedeemSection } from '@/features/join/InviteRedeemSection';
import { QuickStartSection } from '@/features/join/QuickStartSection';
import { VerifierEnrollSection } from '@/features/join/VerifierEnrollSection';
import '@/styles/monitor-join.css';

export function JoinPage() {
  const { client, bootstrap, bootstrapReady } = useSession();
  const simplifiedGithub = bootstrapReady && bootstrap.github_enabled && isSimplifiedAuth(bootstrap);
  const channel = installerChannel(bootstrap.installer_origin);
  const bundle = useQuery({
    key: bootstrapReady && !channel.external ? 'join-client-bundle' : null,
    fetcher: (signal) => reads.clientBundle(client, signal),
  });
  const v3 = channel.external || bundle.data?.client_version?.startsWith('3.') === true;

  useEffect(() => {
    document.title = '接入指南 · ProofMesh';
  }, []);

  return (
    <div className="join-page">
      <div className="page-head">
        <div>
          <h1>接入指南</h1>
          <p className="section-intro">
            {simplifiedGithub
              ? '选择适合你角色的接入方式：一键安装客户端、注册容器化 Verifier 算力节点，或通过 GitHub 登录并签发个人访问令牌。'
              : '选择适合你角色的接入方式：一键安装客户端、注册容器化 Verifier 算力节点，或兑换邀请码。'}
          </p>
        </div>
        <nav className="join-nav-pills" aria-label="接入分区导航">
          <a href="#quick-start">一键接入</a>
          <a href="#verifier">Verifier 节点</a>
          <a href="#invite">{simplifiedGithub ? '登录与令牌' : '邀请码兑换'}</a>
          <a href="#community">社群与帮助</a>
        </nav>
      </div>

      <QuickStartSection channel={channel} bundleQuery={bundle} v3={v3} />
      <VerifierEnrollSection origin={channel.scripts} v3={v3} />
      <InviteRedeemSection />
      <CommunityHelpSection />
    </div>
  );
}
