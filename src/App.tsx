/* Routes.
 *
 *   /                       landing page (lightweight eager entry)
 *   /monitor                cluster monitor (?tab=overview|tasks|models|leaderboard)
 *   /workbench              proof workbench directory
 *   /workbench/:taskId      proof workbench task detail
 *   /join, /join/form       onboarding wizard, verifier enrollment & invite redeem
 *   /auth/github/account    account page (GitHub OAuth landing, `#welcome`)
 *   /account                same page under a short alias
 *   /admin                  admin console (?tab=overview|access|config|verifiers|github|goldbach)
 *
 * Legacy path & hash bookmarks (/live, /status, /tasks, /#live…, /#workbench…,
 * /#invite…, /#admin) redirect seamlessly to their canonical routes.
 */

import { Suspense, lazy, useEffect } from 'react';
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { SITE } from '@/config/site';
import { useSiteNotices } from '@/core/notices';
import { SessionProvider, useSession } from '@/core/session';
import { CopyButton } from '@/components/CopyButton';
import { SiteHeader } from '@/components/SiteHeader';
import { ConfirmProvider, SiteNoticeBar, ToastProvider } from '@/components/ui';
import { WelcomeBanner } from '@/features/welcome/WelcomeBanner';
import { HomePage } from '@/pages/HomePage';

const WelcomePage = lazy(() =>
  import('@/features/welcome/WelcomePage').then((module) => ({ default: module.WelcomePage })),
);
const MonitorPage = lazy(() =>
  import('@/pages/MonitorPage').then((module) => ({ default: module.MonitorPage })),
);
const WorkbenchPage = lazy(() =>
  import('@/pages/WorkbenchPage').then((module) => ({ default: module.WorkbenchPage })),
);
const JoinPage = lazy(() =>
  import('@/pages/JoinPage').then((module) => ({ default: module.JoinPage })),
);
const AccountPage = lazy(() =>
  import('@/pages/AccountPage').then((module) => ({ default: module.AccountPage })),
);
const AdminPage = lazy(() =>
  import('@/pages/AdminPage').then((module) => ({ default: module.AdminPage })),
);

function PageFallback() {
  return (
    <div className="page-loading" role="status" aria-busy="true">
      <div className="card skeleton-card" />
      <span className="sr-only">正在加载页面…</span>
    </div>
  );
}

function Layout() {
  const { bootstrap, githubLogoutFailed } = useSession();
  const notices = useSiteNotices();
  return (
    <div className="shell">
      <a className="skip-link" href="#content">
        跳到正文
      </a>
      <SiteHeader />
      {githubLogoutFailed && bootstrap.github_username ? (
        <p role="alert" className="notice">未能确认退出登录，请重试。当前账号可能仍处于登录状态。</p>
      ) : null}
      <WelcomeBanner />
      <SiteNoticeBar notices={notices} />
      <main id="content" tabIndex={-1}>
        <Suspense fallback={<PageFallback />}>
          <Outlet />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}

function SiteFooter() {
  const { bootstrap } = useSession();
  return (
    <footer className="site-footer">
      <span>ProofMesh{bootstrap.version ? ` · Host v${bootstrap.version}` : ''}</span>
      <div className="footer-links">
        <span>QQ 交流群 {SITE.community.qqGroup}</span>
        <CopyButton text={SITE.community.qqGroup} label="群号" />
        <a aria-describedby="site-feedback-note" href={SITE.feedbackUrl} target="_blank" rel="noreferrer">
          问题反馈
        </a>
        <a href={SITE.repository} target="_blank" rel="noreferrer">
          GitHub
        </a>
      </div>
      <span id="site-feedback-note">GitHub 反馈公开可见，请先移除令牌、邀请码和私有材料。</span>
    </footer>
  );
}

/** Resolves legacy hash console bookmarks (`/#live…`, `/#workbench…`, `/#invite…`, `/#admin`)
 *  to their canonical path routes while preserving invite query parameters. */
export function resolveLegacyHash(hash: string, search: string): string | null {
  if (!hash) return null;
  if (/^#live(\/|$|\?)/.test(hash)) return '/monitor';

  const wbMatch = /^#workbench(?:\/([^?]*))?(?:\?.*)?$/.exec(hash);
  if (wbMatch) {
    const rawTask = wbMatch[1]?.replace(/\/+$/, '') ?? '';
    if (!rawTask) return '/workbench';
    let decoded = rawTask;
    try {
      decoded = decodeURIComponent(rawTask);
    } catch {
      /* keep raw segment if percent-encoding is malformed */
    }
    return `/workbench/${encodeURIComponent(decoded)}`;
  }

  if (/^#invite(\/|$|\?)/.test(hash)) {
    return `/join${search}${hash}`;
  }

  const adminMatch = /^#admin(?:\/[^?]*)?(\?.*)?$/.exec(hash);
  if (adminMatch) {
    return `/admin${adminMatch[1] ?? ''}`;
  }

  return null;
}

/** `/` entry: redirects legacy hash bookmarks or renders the minimalist HomePage. */
function Home() {
  const { hash, search } = useLocation();
  const navigate = useNavigate();
  const legacyTarget = resolveLegacyHash(hash, search);
  useEffect(() => {
    if (legacyTarget) navigate(legacyTarget, { replace: true });
  }, [legacyTarget, navigate]);
  return legacyTarget ? null : <HomePage />;
}

function TaskAliasRedirect() {
  const { taskId } = useParams<{ taskId?: string }>();
  if (!taskId) return <Navigate to="/workbench" replace />;
  return <Navigate to={`/workbench/${encodeURIComponent(taskId)}`} replace />;
}

function SessionLayout() {
  return (
    <SessionProvider>
      <ToastProvider>
        <ConfirmProvider>
          <Layout />
        </ConfirmProvider>
      </ToastProvider>
    </SessionProvider>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="welcome" element={<Suspense fallback={<PageFallback />}><WelcomePage /></Suspense>} />
        <Route element={<SessionLayout />}>
          <Route index element={<Home />} />
          <Route path="monitor" element={<MonitorPage />} />
          <Route path="workbench" element={<WorkbenchPage />} />
          <Route path="workbench/:taskId" element={<WorkbenchPage />} />
          <Route path="tasks" element={<Navigate to="/workbench" replace />} />
          <Route path="tasks/:taskId" element={<TaskAliasRedirect />} />
          <Route path="join" element={<JoinPage />} />
          <Route path="join/form" element={<JoinPage />} />
          <Route path="auth/github/account" element={<AccountPage />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="admin" element={<AdminPage />} />
          <Route path="live" element={<Navigate to="/monitor" replace />} />
          <Route path="status" element={<Navigate to="/monitor" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
