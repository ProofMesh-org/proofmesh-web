/* Routes.
 *
 *   /                       landing page (lightweight eager entry)
 *   /leaderboard            top-level contributor & efficiency leaderboard
 *   /monitor                cluster monitor (?tab=overview|tasks|models|leaderboard)
 *   /notices                site notice index (newest first, linked from the nav)
 *   /notices/:noticeId      site notice detail (linked from the nav index and the bar)
 *   /workbench              proof workbench directory
 *   /workbench/:taskId      proof workbench task detail
 *   /projects               research project entry (v4)
 *   /projects/:projectId    research project workspace (v4)
 *   /join, /join/form       onboarding wizard & verifier enrollment
 *   /auth/github/account    account page (GitHub OAuth landing, `#welcome`)
 *   /account                same page under a short alias
 *   /account/tokens         personal access tokens section of account page
 *   /profile                signed-in contributor profile editor & offline HTML export
 *   /contributors/:memberId shareable contributor profile page
 *   /admin                  admin console (?tab=overview|access|config|verifiers|github|goldbach)
 *
 * Legacy path & hash bookmarks (/live, /status, /tasks, /#live…, /#workbench…,
 * /#invite…, /#admin) redirect seamlessly to their canonical routes.
 */

import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  createBrowserRouter,
  createRoutesFromElements,
  RouterProvider,
  Link,
  Navigate,
  Outlet,
  Route,
  useLocation,
  useNavigationType,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { basePath, relocateBareAuthCallback } from '@/core/base';
import { activeNoticeQueue, useNoticeState, useSiteNotices } from '@/core/notices';
import { SessionProvider, useSession, useSessionAccess } from '@/core/session';
import { SiteHeader } from '@/components/SiteHeader';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ConfirmProvider, SiteNoticeBar, ToastProvider } from '@/components/ui';
import { HomePage } from '@/pages/HomePage';

const loadLeaderboardPage = () => import('@/pages/LeaderboardPage');
const loadMonitorPage = () => import('@/pages/MonitorPage');
const loadWorkbenchPage = () => import('@/pages/WorkbenchPage');
const loadProjectsPage = () => import('@/pages/ProjectsPage');
const loadProjectWorkbenchPage = () => import('@/pages/ProjectWorkbenchPage');
const loadNoticePage = () => import('@/pages/NoticePage');
const loadNoticesPage = () => import('@/pages/NoticesPage');
const loadJoinPage = () => import('@/pages/JoinPage');
const loadAccountPage = () => import('@/pages/AccountPage');
const loadProfilePage = () => import('@/pages/ProfilePage');
const loadAdminPage = () => import('@/pages/AdminPage');

const WelcomePage = lazy(() =>
  import('@/features/welcome/WelcomePage').then((module) => ({ default: module.WelcomePage })),
);
const LeaderboardPage = lazy(() =>
  loadLeaderboardPage().then((module) => ({ default: module.LeaderboardPage })),
);
const MonitorPage = lazy(() =>
  loadMonitorPage().then((module) => ({ default: module.MonitorPage })),
);
const WorkbenchPage = lazy(() =>
  loadWorkbenchPage().then((module) => ({ default: module.WorkbenchPage })),
);
const ProjectsPage = lazy(() =>
  loadProjectsPage().then((module) => ({ default: module.ProjectsPage })),
);
const ProjectWorkbenchPage = lazy(() =>
  loadProjectWorkbenchPage().then((module) => ({ default: module.ProjectWorkbenchPage })),
);
const NoticePage = lazy(() =>
  loadNoticePage().then((module) => ({ default: module.NoticePage })),
);
const NoticesPage = lazy(() =>
  loadNoticesPage().then((module) => ({ default: module.NoticesPage })),
);
const JoinPage = lazy(() =>
  loadJoinPage().then((module) => ({ default: module.JoinPage })),
);
const AccountPage = lazy(() =>
  loadAccountPage().then((module) => ({ default: module.AccountPage })),
);
const ProfilePage = lazy(() =>
  loadProfilePage().then((module) => ({ default: module.ProfilePage })),
);
const AdminPage = lazy(() =>
  loadAdminPage().then((module) => ({ default: module.AdminPage })),
);

const ROUTE_PREFETCH: Record<string, () => Promise<unknown>> = {
  '/leaderboard': loadLeaderboardPage,
  '/monitor': loadMonitorPage,
  '/workbench': loadWorkbenchPage,
  '/projects': loadProjectsPage,
  '/notices': loadNoticesPage,
  '/join': loadJoinPage,
  '/account': loadAccountPage,
  '/auth/github/account': loadAccountPage,
  '/profile': loadProfilePage,
  '/admin': loadAdminPage,
};

function prefetchRoute(to: string): void {
  const load = ROUTE_PREFETCH[to];
  if (load) void load().catch(() => undefined);
}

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

/** Route changes behave like a real navigation: a push starts at the top and
 *  hands focus to the main landmark, while history pops return to the recorded
 *  scroll position. Query-only changes (tabs/filters) deliberately do neither. */
function RouteNavigationEffect() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const pathRef = useRef(location.pathname);

  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    return () => {
      window.history.scrollRestoration = previous;
    };
  }, []);

  useEffect(() => {
    // Only the scroll event records the position: reading `window.scrollY` in the
    // cleanup would capture the next (possibly shorter) page's clamped offset and
    // overwrite the position saved for this history entry.
    const save = () => positions.current.set(location.key, window.scrollY);
    window.addEventListener('scroll', save, { passive: true });
    return () => window.removeEventListener('scroll', save);
  }, [location.key]);

  useEffect(() => {
    if (pathRef.current === location.pathname) return;
    pathRef.current = location.pathname;
    if (navigationType === 'POP') {
      const saved = positions.current.get(location.key) ?? 0;
      if (saved <= 0) {
        window.requestAnimationFrame(() => window.scrollTo(0, 0));
        return;
      }
      // Lazy routes may still be mounting (skeleton shorter than `saved`), so keep
      // re-applying the saved offset until the restored content is tall enough,
      // and stop as soon as the visitor starts scrolling themselves.
      let cancelled = false;
      let frame = 0;
      const attempt = () => {
        if (cancelled) return;
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        if (maxScroll >= saved) {
          window.scrollTo(0, saved);
          if (Math.abs(window.scrollY - saved) <= 1) return;
        }
        frame = window.requestAnimationFrame(attempt);
      };
      frame = window.requestAnimationFrame(attempt);
      const cancel = () => {
        cancelled = true;
      };
      const timeout = window.setTimeout(cancel, 3000);
      window.addEventListener('wheel', cancel, { passive: true, once: true });
      window.addEventListener('touchstart', cancel, { passive: true, once: true });
      window.addEventListener('keydown', cancel, { once: true });
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(frame);
        window.clearTimeout(timeout);
        window.removeEventListener('wheel', cancel);
        window.removeEventListener('touchstart', cancel);
        window.removeEventListener('keydown', cancel);
      };
    }
    window.scrollTo(0, 0);
    document.getElementById('content')?.focus({ preventScroll: true });
  }, [location.key, location.pathname, navigationType]);

  return null;
}

function GithubLogoutBanner() {
  const { bootstrap, githubLogoutFailed } = useSession();
  if (!githubLogoutFailed || !bootstrap.github_username) return null;
  return (
    <p role="alert" className="notice">
      未能确认退出登录，请重试。当前账号可能仍处于登录状态。
    </p>
  );
}

function Layout() {
  const notices = useSiteNotices();
  const noticeState = useNoticeState();
  const unreadNoticeCount = activeNoticeQueue(notices, noticeState).length;
  return (
    <div className="shell">
      <RouteNavigationEffect />
      <a className="skip-link" href="#content">
        跳到正文
      </a>
      <SiteHeader noticeCount={unreadNoticeCount} onPrefetchRoute={prefetchRoute} />
      <GithubLogoutBanner />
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
  const { bootstrap } = useSessionAccess();
  return (
    <footer className="site-footer">
      <span>ProofMesh{bootstrap.version ? ` · Host v${bootstrap.version}` : ''}</span>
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

function NotFoundPage() {
  useEffect(() => {
    document.title = '页面不存在 · ProofMesh';
  }, []);
  return (
    <div className="stack">
      <div className="page-head">
        <h1>页面不存在</h1>
      </div>
      <section className="card empty-state">
        <p>这个地址不存在，可能已迁移或拼写有误。</p>
        <div className="actions">
          <Link className="button button-small button-primary" to="/">返回首页</Link>
          <Link className="button button-small button-quiet" to="/monitor">查看监控</Link>
        </div>
      </section>
    </div>
  );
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
        <Route
          path="welcome"
          element={
            <ErrorBoundary
              label="页面"
              heading="页面加载失败"
              hint="可能是发布窗口内旧代码分块已失效或网络中断。请刷新页面重新加载；若仍失败，请稍后重试。"
              errorTitle="页面加载失败 · ProofMesh"
            >
              <Suspense fallback={<PageFallback />}>
                <WelcomePage />
              </Suspense>
            </ErrorBoundary>
          }
        />
        <Route element={<SessionLayout />}>
          <Route index element={<Home />} />
          <Route path="leaderboard" element={<LeaderboardPage />} />
          <Route path="monitor" element={<MonitorPage />} />
          <Route path="notices" element={<NoticesPage />} />
          <Route path="notices/:noticeId" element={<NoticePage />} />
        <Route path="workbench" element={<WorkbenchPage />} />
        <Route path="workbench/:taskId" element={<WorkbenchPage />} />
        <Route path="projects" element={<ProjectsPage />} />
        <Route path="projects/:projectId" element={<ProjectWorkbenchPage />} />
        <Route path="projects/:projectId/work/:workId" element={<ProjectWorkbenchPage />} />
        <Route path="projects/:projectId/deliveries/:deliveryId" element={<ProjectWorkbenchPage />} />
          <Route path="tasks" element={<Navigate to="/workbench" replace />} />
          <Route path="tasks/:taskId" element={<TaskAliasRedirect />} />
          <Route path="join" element={<JoinPage />} />
          <Route path="join/form" element={<JoinPage />} />
          <Route path="auth/github/account" element={<AccountPage />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="account/tokens" element={<AccountPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="contributors/:memberId" element={<ProfilePage />} />
          <Route path="admin" element={<AdminPage />} />
          <Route path="live" element={<Navigate to="/monitor" replace />} />
          <Route path="status" element={<Navigate to="/monitor" replace />} />
          <Route path="*" element={<NotFoundPage />} />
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
