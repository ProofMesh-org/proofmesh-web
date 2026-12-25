import { useState } from 'react';
import { ProofMeshMark } from '@/components/icons';
import { withBase } from '@/core/base';
import './welcome.css';

const SEEN_KEY = 'proofmesh_welcome_seen';
export function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    // The banner can still be dismissed for this visit if storage is disabled.
  }
}

// Keep in-memory form state in its original tab.
export function WelcomeLink({ banner = false }: { banner?: boolean }) {
  return (
    <a
      className={banner ? 'welcome-banner-link' : 'welcome-help'}
      href={withBase('/welcome')}
      target="_blank"
      rel="noreferrer"
      title="在新标签页打开新手指南，保留当前页面"
      aria-label={banner ? undefined : '帮助：新手指南'}
    >
      {banner ? '查看新手指南' : '帮助'} <span aria-hidden="true">↗</span>
    </a>
  );
}

export function WelcomeBanner() {
  const [visible, setVisible] = useState(() => {
    try {
      return localStorage.getItem(SEEN_KEY) !== '1';
    } catch {
      return true;
    }
  });

  if (!visible) return null;
  return (
    <aside className="welcome-banner" aria-label="首次使用提示">
      <span className="welcome-banner-mark" aria-hidden="true">
        <ProofMeshMark size={36} />
      </span>
      <div className="welcome-banner-copy">
        <p className="welcome-banner-kicker">FIRST VISIT</p>
        <p className="welcome-banner-title">第一次来 ProofMesh？</p>
        <p className="welcome-banner-text">先花两分钟看看新手指南，再选择你的角色开始。</p>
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
    </aside>
  );
}
