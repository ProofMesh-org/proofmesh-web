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
  const { connected } = useSession();
  const { data } = useQuery<SiteNoticesResponse>({
    key: `site-notices:${connected ? 'auth' : 'anon'}`,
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

function ConsoleApp() {
  const route = useConsoleRoute();
  const { bootstrap, authEpoch, health, connected } = useSession();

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
        showAuthForm={!bootstrap.github_enabled && route.tab !== 'admin'}
      />
      <SiteNotices />
      <DestinationNav route={route} />
      <StatusMessage />
      {/* Remounting on credential change resets every view's local state, matching
          the Engine's "swap in empty templates, then update()" behaviour. */}
      <div key={`${authEpoch}:${connected ? 'auth' : 'anon'}`} id="console-view">
        {route.tab === 'live' ? <LiveView sub={route.sub} /> : null}
        {route.tab === 'workbench' ? <WorkbenchView taskId={route.sub} /> : null}
        {route.tab === 'invite' ? <JoinView query={route.inviteQuery} /> : null}
        {route.tab === 'admin' ? <AdminView /> : null}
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
