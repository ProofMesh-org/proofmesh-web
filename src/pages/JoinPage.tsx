/* Join page (`/join` and `/join/form`):
 *   1. One-click onboarding wizard & client artifact verification
 *   2. Independent draft Verifier onboarding through the v3 installer
 *   3. Official QQ community & static feedback / help entries
 */

import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { reads } from '@/api/endpoints';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { installerChannel } from '@/features/join/install';
import { CommunityHelpSection } from '@/features/join/CommunityHelpSection';
import { QuickStartSection } from '@/features/join/QuickStartSection';
import { VerifierEnrollSection } from '@/features/join/VerifierEnrollSection';
import '@/styles/monitor-join.css';

export function JoinPage() {
  const { client, bootstrap, bootstrapReady } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const channel = installerChannel(bootstrap.installer_origin, bootstrap.github_device_pat);
  const bundle = useQuery({
    key: bootstrapReady && !channel.external ? 'join-client-bundle' : null,
    fetcher: (signal) => reads.clientBundle(client, signal),
  });
  const clientMajor = Number.parseInt(bundle.data?.client_version ?? '', 10);
  const v3 = bootstrapReady && (channel.external || (Number.isFinite(clientMajor) && clientMajor >= 3));
  const canInstallVerifier = v3 && bootstrap.remote_verifier !== false && channel.scripts.startsWith('https://');

  useEffect(() => {
    document.title = '接入指南 · ProofMesh';
  }, []);

  const hasRetiredInviteBookmark = /^#invite(?:\/|$|\?)/.test(location.hash) || new URLSearchParams(location.search).has('code');
  useEffect(() => {
    if (hasRetiredInviteBookmark) navigate('/account', { replace: true });
  }, [hasRetiredInviteBookmark, navigate]);

  if (hasRetiredInviteBookmark) return null;

  return (
    <div className="join-page">
      <div className="page-head">
        <div>
          <h1>接入指南</h1>
          <p className="section-intro">
            {bootstrap.github_enabled
              ? '运行安装命令，选择角色，在 GitHub 输入终端显示的一次性设备码。'
              : '运行安装命令，选择角色，并按安装器提示完成凭据配置。'}
          </p>
        </div>
        <nav className="join-nav-pills" aria-label="接入分区导航">
          <a href="#quick-start">一键接入</a>
          <a href="#verifier">Verifier 节点</a>
          <a href="#community">社群与帮助</a>
        </nav>
      </div>

      <QuickStartSection channel={channel} bundleQuery={bundle} v3={v3} canInstallVerifier={canInstallVerifier} />
      <VerifierEnrollSection
        canInstall={canInstallVerifier}
        dev={channel.dev}
        githubEnabled={bootstrap.github_enabled}
      />
      <CommunityHelpSection />
    </div>
  );
}
