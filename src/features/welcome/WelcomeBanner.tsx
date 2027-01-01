import { useState } from 'react';
import { ProofMeshMark } from '@/components/icons';
import { WelcomeLink } from '@/components/WelcomeLink';
import { githubBindingState, useSessionAccess } from '@/core/session';
import './welcome.css';

const SEEN_KEY = 'proofmesh_welcome_seen';
export function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    // The banner can still be dismissed for this visit if storage is disabled.
  }
}

export function WelcomeBanner() {
  const { bootstrap, bootstrapReady, connected } = useSessionAccess();
  const [visible, setVisible] = useState(() => {
    try {
      return localStorage.getItem(SEEN_KEY) !== '1';
    } catch {
      return true;
    }
  });

  if (!visible) return null;
  const showSignup = bootstrapReady && bootstrap.github_enabled && !connected
    && githubBindingState(bootstrap) === 'anonymous';
  return (
    <div className="welcome-banner" role="note" aria-label="首次使用提示">
      <span className="welcome-banner-mark" aria-hidden="true">
        <ProofMeshMark size={30} />
      </span>
      <div className="welcome-banner-copy">
        <p className="welcome-banner-title">第一次来 ProofMesh？</p>
        <p className="welcome-banner-text">
          {showSignup ? (
            <>
              还没有 GitHub 账号？先
              <a className="welcome-signup" href="https://github.com/signup" target="_blank" rel="noopener noreferrer">
                注册 GitHub 账号（新标签页）
              </a>
              并验证邮箱，再回到本页点「GitHub 登录」。
            </>
          ) : '花两分钟了解角色与接入步骤。'}
        </p>
      </div>
      <WelcomeLink banner />
      <button
        type="button"
        className="welcome-banner-close"
        aria-label="关闭新手指南提示"
        onClick={() => {
          markSeen();
          setVisible(false);
        }}
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}
