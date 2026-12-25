/* Routes.
 *
 *   /                       landing page (lightweight eager entry)
 *   /monitor                cluster monitor (?tab=overview|tasks|models|leaderboard)
 *   /notices                site notice index (newest first, linked from the nav)
 *   /notices/:noticeId      site notice detail (linked from the nav index and the bar)
 *   /workbench              proof workbench directory
 *   /workbench/:taskId      proof workbench task detail
 *   /projects               research project entry (#725 1B)
 *   /projects/:projectId    research project workspace (#725 E2)
 *   /patrol                 result patrol queue (#642 slice 3)
 *   /join, /join/form       onboarding wizard & verifier enrollment
 *   /auth/github/account    account page (GitHub OAuth landing, `#welcome`)
 *   /account                same page under a short alias
 *   /account/tokens         personal access tokens section of account page
 *   /admin                  admin console (?tab=overview|access|config|verifiers|github|goldbach)
 *
 * Legacy path & hash bookmarks (/live, /status, /tasks, /#live…, /#workbench…,
 * /#admin) redirect seamlessly to their canonical routes.
 */

import { Suspense, lazy, useEffect, useLayoutEffect, useState } from 'react';
import {
  createBrowserRouter,
  createRoutesFromElements,
  RouterProvider,
  Navigate,
  Outlet,
  Route,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { basePath, relocateBareAuthCallback } from '@/core/base';
import { useSiteNotices } from '@/core/notices';
import { SessionProvider, useSession } from '@/core/session';
import { SiteHeader } from '@/components/SiteHeader';
import { ErrorBoundary } from '@/components/ErrorBoundary';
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
const ProjectsPage = lazy(() =>
  import('@/pages/ProjectsPage').then((module) => ({ default: module.ProjectsPage })),
);
const ProjectWorkbenchPage = lazy(() =>
  import('@/pages/ProjectWorkbenchPage').then((module) => ({ default: module.ProjectWorkbenchPage })),
);
const PatrolPage = lazy(() =>
  import('@/pages/PatrolPage').then((module) => ({ default: module.PatrolPage })),
);
const NoticePage = lazy(() =>
  import('@/pages/NoticePage').then((module) => ({ default: module.NoticePage })),
);
const NoticesPage = lazy(() =>
  import('@/pages/NoticesPage').then((module) => ({ default: module.NoticesPage })),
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
  useEffect(() => {
    document.title = '正在加载页面… · ProofMesh';
  }, []);

  return (
    <div className="page-loading" role="status" aria-busy="true">
      <div className="card skeleton-card" />
      <span className="sr-only">正在加载页面…</span>
    </div>
  );
}

/** A route-level boundary turns a failed lazy chunk during a rolling deploy
 *  into a recoverable card instead of leaving the previous route on screen. */
function RouteOutlet() {
  const location = useLocation();
  return (
    <ErrorBoundary
      resetKey={location.pathname}
      label="页面"
      heading="页面加载失败"
      hint="可能是发布窗口内旧代码分块已失效或网络中断。请刷新页面重新加载；若仍失败，请稍后重试。"
      errorTitle="页面加载失败 · ProofMesh"
    >
      <Suspense fallback={<PageFallback />}>
        <Outlet />
      </Suspense>
    </ErrorBoundary>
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
        <RouteOutlet />
      </main>
      <SiteFooter />
    </div>
  );
}

/** Footer 只保留 Host 版本号标示：群号、复制按钮、反馈链接与提醒小字都已移除，
 *  相关入口改由首页与成员接入页承载。 */
function SiteFooter() {
  const { bootstrap } = useSession();
  return (
    <footer className="site-footer">
      <span>ProofMesh{bootstrap.version ? ` · Host v${bootstrap.version}` : ''}</span>
    </footer>
  );
}

/** Resolves legacy hash console bookmarks (`/#live…`, `/#workbench…`, `/#admin`)
 *  to their canonical path routes. */
export function resolveLegacyHash(hash: string, _search: string): string | null {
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
    return '/account';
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

function createAppRouter() {
  return createBrowserRouter(createRoutesFromElements(
      <>
        <Route path="welcome" element={<Suspense fallback={<PageFallback />}><WelcomePage /></Suspense>} />
        <Route element={<SessionLayout />}>
          <Route index element={<Home />} />
          <Route path="monitor" element={<MonitorPage />} />
          <Route path="notices" element={<NoticesPage />} />
          <Route path="notices/:noticeId" element={<NoticePage />} />
        <Route path="workbench" element={<WorkbenchPage />} />
        <Route path="workbench/:taskId" element={<WorkbenchPage />} />
        <Route path="projects" element={<ProjectsPage />} />
        <Route path="projects/:projectId" element={<ProjectWorkbenchPage />} />
        <Route path="projects/:projectId/work/:workId" element={<ProjectWorkbenchPage />} />
        <Route path="projects/:projectId/deliveries/:deliveryId" element={<ProjectWorkbenchPage />} />
          <Route path="patrol" element={<PatrolPage />} />
          <Route path="tasks" element={<Navigate to="/workbench" replace />} />
          <Route path="tasks/:taskId" element={<TaskAliasRedirect />} />
          <Route path="join" element={<JoinPage />} />
          <Route path="join/form" element={<JoinPage />} />
          <Route path="auth/github/account" element={<AccountPage />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="account/tokens" element={<AccountPage />} />
          <Route path="admin" element={<AdminPage />} />
          <Route path="live" element={<Navigate to="/monitor" replace />} />
          <Route path="status" element={<Navigate to="/monitor" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </>
  ), { basename: basePath() || '/' });
}

export default function App() {
  const [router, setRouter] = useState<ReturnType<typeof createAppRouter> | null>(null);
  useLayoutEffect(() => {
    relocateBareAuthCallback();
    const current = createAppRouter();
    setRouter(current);
    return () => current.dispose();
  }, []);
  return router && <RouterProvider router={router} useTransitions={false} />;
}
