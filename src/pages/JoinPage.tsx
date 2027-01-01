/* Join page (`/join` and `/join/form`):
 *   1. One-click onboarding wizard (v3+ installer with GitHub Device Flow + PAT)
 *   2. Independent draft Verifier onboarding through the v3 installer
 *   3. Official QQ community & static feedback / help entries
 */

import { useEffect, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useSessionAccess } from '@/core/session';
import { installerChannel } from '@/core/install';
import { CommunityHelpSection } from '@/features/join/CommunityHelpSection';
import { QuickStartSection } from '@/features/join/QuickStartSection';
import { VerifierEnrollSection } from '@/features/join/VerifierEnrollSection';
import '@/styles/monitor-join.css';

export function JoinPage() {
  const { hash } = useLocation();
  const { bootstrap, bootstrapReady } = useSessionAccess();
  const channel = useMemo(
    () => installerChannel(bootstrap.installer_origin, bootstrap.github_device_pat, bootstrap.installer_channel),
    [bootstrap.installer_origin, bootstrap.github_device_pat, bootstrap.installer_channel],
  );
  const v3 = bootstrapReady;
  const canInstallVerifier = v3 && bootstrap.remote_verifier !== false && channel.scripts.startsWith('https://');

  useEffect(() => {
    document.title = '接入指南 · ProofMesh';
  }, []);

  useEffect(() => {
    if (!bootstrapReady) return;
    function showSection(fragment: string) {
      const target = document.getElementById(fragment.slice(1));
      if (!target?.classList.contains('join-section')) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }

    // The installer changes the layout after native fragment navigation.
    const active = document.activeElement;
    if (hash && window.scrollY === 0 && (active === document.body || active?.id === 'content')) {
      showSection(hash);
    }
    // The app manages scroll restoration manually, including same-page history.
    const onHashChange = () => showSection(window.location.hash);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [bootstrapReady, hash]);

  return (
    <div className="join-page">
      <div className="page-head">
        <div>
          <h1>接入指南</h1>
          <p className="section-intro">
            {bootstrap.github_enabled
              ? '选择角色，运行安装命令，在 GitHub 输入终端显示的一次性设备码。'
              : '选择角色，运行安装命令，并按安装器提示完成凭据配置。'}
          </p>
        </div>
        <nav className="join-nav-pills" aria-label="接入分区导航">
          <a href="#quick-start">一键接入</a>
          <a href="#verifier">Verifier 节点</a>
          <a href="#community">社群与帮助</a>
        </nav>
      </div>

      <QuickStartSection channel={channel} v3={v3} canInstallVerifier={canInstallVerifier} />
      <VerifierEnrollSection
        canInstall={canInstallVerifier}
        dev={channel.dev}
        githubEnabled={bootstrap.github_enabled}
      />
      <CommunityHelpSection />
    </div>
  );
}
