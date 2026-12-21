/* Join page (`/join` and `/join/form`):
 *   1. One-click onboarding wizard & client artifact verification
 *   2. Pure Verifier node enrollment (`proofmesh-client worker enroll` + Docker Compose)
 *   3. Invite code redemption (`#invite`, `?code=...`, `#invite?code=...`)
 *   4. Official QQ community & static feedback / help entries
 */

import { useEffect } from 'react';
import { reads } from '@/api/endpoints';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { installerChannel } from '@/features/join/install';
import { CommunityHelpSection } from '@/features/join/CommunityHelpSection';
import { InviteRedeemSection } from '@/features/join/InviteRedeemSection';
import { QuickStartSection } from '@/features/join/QuickStartSection';
import { VerifierEnrollSection } from '@/features/join/VerifierEnrollSection';
import '@/styles/monitor-join.css';

export function JoinPage() {
  const { client, bootstrap, bootstrapReady } = useSession();
  const channel = installerChannel(bootstrap.installer_origin, bootstrap.github_device_pat);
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
            运行安装命令，选择角色，在 GitHub 输入终端显示的一次性设备码。
          </p>
        </div>
        <nav className="join-nav-pills" aria-label="接入分区导航">
          <a href="#quick-start">一键接入</a>
          <a href="#verifier">Verifier 节点</a>
          {!bootstrap.github_device_pat && <a href="#invite">邀请码兑换</a>}
          <a href="#community">社群与帮助</a>
        </nav>
      </div>

      <QuickStartSection channel={channel} bundleQuery={bundle} v3={v3} />
      <VerifierEnrollSection origin={channel.scripts} v3={v3} />
      {!bootstrap.github_device_pat && <InviteRedeemSection />}
      <CommunityHelpSection />
    </div>
  );
}
