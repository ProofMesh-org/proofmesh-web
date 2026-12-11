/* Console shell: masthead, destination nav, site notices and the routed views.
 *
 * Route ownership keeps the Engine's hash scheme (see core/router.ts), so existing
 * invite links and bookmarks keep working:
 *   /            console (#live | #workbench/<task> | #invite | #admin)
 *   /join, /join/form  legacy entry points → /#invite (the code lives in the fragment)
 *   /account     GitHub member center (its own full-page layout)
 */

import { useEffect, useRef, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { SessionProvider, useApi, useSession } from '@/core/session';
import { useConsoleRoute, type ConsoleRoute, type Destination } from '@/core/router';
import { StatusMessage, UIProvider } from '@/core/ui';
import { POLL_INTERVAL_MS } from '@/api/config';
import { useQuery } from '@/core/hooks';
import { reads } from '@/api/endpoints';
import type { SiteNoticesResponse } from '@/api/types';
import { Masthead } from '@/components/Masthead';
import { AdminIcon, InviteIcon, LiveIcon, WorkbenchIcon } from '@/components/icons';
import { LiveView } from '@/features/live/LiveView';
import { WorkbenchView } from '@/features/workbench/WorkbenchView';
import { AdminView } from '@/features/admin/AdminView';
import { JoinView } from '@/features/join/JoinView';
import { AccountPage } from '@/features/account/AccountPage';

const NAV: Array<{ id: Destination; label: string; Icon: typeof LiveIcon }> = [
  { id: 'live', label: '集群概览', Icon: LiveIcon },
  { id: 'workbench', label: '任务工作台', Icon: WorkbenchIcon },
  { id: 'invite', label: '成员接入', Icon: InviteIcon },
  { id: 'admin', label: '管理员', Icon: AdminIcon },
];

function DestinationNav({ route }: { route: ConsoleRoute }) {
  return (
    <nav className="destinations" aria-label="主导航">
      {NAV.map(({ id, label, Icon }) => (
        <a key={id} href={`#${id}`} aria-current={route.tab === id ? 'page' : undefined}>
          <Icon aria-hidden="true" />
          {label}
        </a>
      ))}
    </nav>
  );
}

function SiteNotices() {
  const api = useApi();
  const { connected, sessionReady } = useSession();
  const { data } = useQuery<SiteNoticesResponse>({
    key: `site-notices:${connected ? 'auth' : 'anon'}`,
    /* 身份未就绪前不发请求：否则先按匿名读完再按授权重读，公告会闪一下。 */
    enabled: sessionReady,
    interval: POLL_INTERVAL_MS,
    fetcher: () => reads.siteNotices(api),
  });
  const notices = data?.notices ?? [];
  if (!notices.length) return <section id="site-notices" hidden aria-label="站点公告" />;
  return (
    <section id="site-notices" aria-label="站点公告">
      {notices.map((notice, index) => (
        <p
          key={notice.id ?? index}
          className={notice.level && notice.level !== 'info' ? notice.level : undefined}
        >
          {notice.body}
        </p>
      ))}
    </section>
  );
}

function UpdateBanner({ version }: { version?: string | null }) {
  const seen = useRef('');
  const [message, setMessage] = useState('');
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!version) return;
    if (seen.current && seen.current !== version) {
      setMessage(`Host 已更新至 v${version}，刷新页面即可使用新版本。`);
      setDismissed(false);
    }
    seen.current = version;
  }, [version]);

  if (!message || dismissed) return <section id="update-banner" role="status" hidden />;
  return (
    <section id="update-banner" role="status">
      <span id="update-message">{message}</span>
      <button type="button" id="reload-page" onClick={() => location.reload()}>
        立即刷新
      </button>
      <button type="button" onClick={() => setDismissed(true)}>
        稍后
      </button>
    </section>
  );
}

/**
 * 会话未就绪时的稳定占位（#66）。
 *
 * 登录态的 GitHub 身份由异步 bootstrap 解析：若此时先按匿名渲染 live 视图，
 * 身份到达后 `connected` 由 false 变 true，外壳就会把整棵 live 子树卸载重建
 * ——磁贴动画重播、数字先清空再填回。这里改成「身份确定前只渲染骨架、视图
 * 挂载时即带着最终身份」，视图因此只挂载一次。
 *
 * 骨架只存在于 bootstrap 解析期间（成功、失败、超时都会放行），布局与磁贴区
 * 同构，替换成真实视图时不会因为「匿名版被替换」而闪动。
 */
function ConsoleSkeleton() {
  return (
    <div className="console-skeleton" role="status" aria-live="polite" aria-busy="true">
      <span className="console-skeleton-title" aria-hidden="true" />
      <div className="console-skeleton-tiles" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <span key={index} className="console-skeleton-tile" />
        ))}
      </div>
      <p className="console-skeleton-hint">正在恢复会话…</p>
    </div>
  );
}

/** Exported for the session first-paint tests (#66). */
export function ConsoleApp() {
  const route = useConsoleRoute();
  const { bootstrap, health, sessionReady } = useSession();

  useEffect(() => {
    const titles: Record<Destination, string> = {
      live: route.sub === 'tiers' ? '模型分级指南 · ProofMesh' : '集群概览 · ProofMesh',
      workbench: '任务工作台 · ProofMesh',
      invite: '成员接入 · ProofMesh',
      admin: '管理员控制台 · ProofMesh',
    };
    document.title = titles[route.tab];
  }, [route.tab, route.sub]);

  return (
    <main>
      <UpdateBanner version={health?.version} />
      <Masthead
        hostVersion={health?.version}
        showAuthForm={sessionReady && !bootstrap.github_enabled && route.tab !== 'admin'}
      />
      <SiteNotices />
      <DestinationNav route={route} />
      <StatusMessage />
      {/* 视图只在身份确定后挂载一次。之前这里用 `key={authEpoch}:{anon|auth}`
          强制重建：#66 中 GitHub cookie 身份异步到达把 anon 切成 auth，整棵
          live 子树被卸载重建。凭据切换的数据隔离已由各视图的查询 key
          （含 authEpoch）负责，不再需要卸载组件树。 */}
      <div id="console-view" data-session={sessionReady ? 'ready' : 'pending'}>
        {sessionReady ? (
          <>
            {route.tab === 'live' ? <LiveView sub={route.sub} /> : null}
            {route.tab === 'workbench' ? <WorkbenchView taskId={route.sub} /> : null}
            {route.tab === 'invite' ? <JoinView query={route.inviteQuery} /> : null}
            {route.tab === 'admin' ? <AdminView /> : null}
          </>
        ) : (
          <ConsoleSkeleton />
        )}
      </div>
    </main>
  );
}

/** /join and /join/form are legacy entry points: the invite code lives in the fragment. */
function JoinRedirect() {
  useEffect(() => {
    const hash = location.hash || '#invite';
    location.replace(`/${hash.startsWith('#') ? hash : `#${hash}`}`);
  }, []);
  return null;
}

export default function App() {
  return (
    <UIProvider>
      <BrowserRouter>
        <SessionProvider>
          <Routes>
            <Route path="/auth/github/account" element={<AccountPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/join" element={<JoinRedirect />} />
            <Route path="/join/form" element={<JoinRedirect />} />
            <Route path="*" element={<ConsoleApp />} />
          </Routes>
        </SessionProvider>
      </BrowserRouter>
    </UIProvider>
  );
}
