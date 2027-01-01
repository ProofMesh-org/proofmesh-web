import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useSessionAccess } from '@/core/session';
import { CommunityHelpSection } from '@/features/join/CommunityHelpSection';
import { QuickStartSection } from '@/features/join/QuickStartSection';
import { VerifierEnrollSection } from '@/features/join/VerifierEnrollSection';
import { useInstallation } from '@/features/join/useInstallation';
import '@/styles/monitor-join.css';
import '@/features/join/join-flow.css';

export function JoinPage() {
  const { bootstrap, authEpoch } = useSessionAccess();
  const { search, hash } = useLocation();
  const installation = useInstallation();

  useEffect(() => {
    document.title = '接入指南 · ProofMesh';
  }, []);

  useEffect(() => {
    if (installation.loading) return;

    // Only focus our own three public destinations, never an invite fragment.
    function showSection(fragment: string) {
      if (!['#quick-start', '#verifier', '#community'].includes(fragment)) return;
      const section = document.getElementById(fragment.slice(1));
      section?.focus({ preventScroll: true });
      section?.scrollIntoView?.({ block: 'start' });
    }

    // Don't override scrolling or keyboard interaction while the installer loaded.
    const active = document.activeElement;
    if (window.scrollY === 0 && (active === document.body || active?.id === 'content')) {
      showSection(hash);
    }

    // The app manages scroll restoration manually, including same-page history.
    const onHashChange = () => showSection(window.location.hash);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [hash, search, installation.loading]);

  return (
    <div className="join-page">
      <div className="page-head">
        <div>
          <h1>接入指南</h1>
          <p className="section-intro">
            {installation.loading || bootstrap.github_enabled
              ? '选择用途和电脑系统，自己运行命令，或请本机 AI 助手代装。'
              : '已有凭据可按安装器提示完成凭据配置。首次接入请确认本站支持的授权方式。'}
          </p>
        </div>
        <nav className="join-nav-pills" aria-label="接入分区导航">
          <a href="#quick-start">一键接入</a>
          <a href="#verifier">Verifier 节点</a>
          <a href="#community">社群与帮助</a>
        </nav>
      </div>
      <QuickStartSection key={`${authEpoch}:${search}`} installation={installation} search={search} />
      <VerifierEnrollSection
        canInstall={installation.canInstallVerifier}
        loading={installation.loading}
        dev={installation.dev}
        githubEnabled={bootstrap.github_enabled && bootstrap.github_device_pat === true}
      />
      <CommunityHelpSection />
    </div>
  );
}
