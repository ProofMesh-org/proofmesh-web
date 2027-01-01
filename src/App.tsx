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

import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { activeNoticeQueue, sanitizeLegacyNoticeLocation, SiteNoticesProvider, useNoticeState, useSiteNotices } from '@/core/notices';
import { SessionProvider, useSession } from '@/core/session';
import { SiteHeader } from '@/components/SiteHeader';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ConfirmProvider, SiteNoticeBar, ToastProvider } from '@/components/ui';
import { HomePage } from '@/pages/HomePage';
import { routeChunk, canPrefetchCode } from '@/core/routeChunk';
import { restoreRouteScroll } from '@/core/restoreRouteScroll';
import { useMonitorSources, type MonitorSources } from '@/features/monitor/useMonitorSources';
import { parseMonitorTab } from '@/features/monitor/types';
import { directorySearch } from '@/features/workbench/directoryFilters';
import { RecentTaskProvider } from '@/features/workbench/recentTask';
import { parseWorkbenchTab } from '@/features/workbench/tabs';

const WelcomePage = routeChunk(
  () => import('@/features/welcome/WelcomePage').then((m) => m.WelcomePage), PageFallback,
);
const LeaderboardPage = routeChunk(
  () => import('@/pages/LeaderboardPage').then((m) => m.LeaderboardPage), PageFallback,
);
const MonitorPage = routeChunk<MonitorSources>(
  () => import('@/pages/MonitorPage').then((m) => m.MonitorView), PageFallback,
);
const WorkbenchPage = routeChunk(
  () => import('@/pages/WorkbenchPage').then((m) => m.WorkbenchPage), PageFallback,
);
const ProjectsPage = routeChunk(
  () => import('@/pages/ProjectsPage').then((m) => m.ProjectsPage), PageFallback,
);
const ProjectWorkbenchPage = routeChunk(
  () => import('@/pages/ProjectWorkbenchPage').then((m) => m.ProjectWorkbenchPage), PageFallback,
);
const NoticePage = routeChunk(
  () => import('@/pages/NoticePage').then((m) => m.NoticePage), PageFallback,
);
const NoticesPage = routeChunk(
  () => import('@/pages/NoticesPage').then((m) => m.NoticesPage), PageFallback,
);
const JoinPage = routeChunk(
  () => import('@/pages/JoinPage').then((m) => m.JoinPage), PageFallback,
);
const AccountPage = routeChunk(
  () => import('@/pages/AccountPage').then((m) => m.AccountPage), PageFallback,
);
const ProfilePage = routeChunk(
  () => import('@/pages/ProfilePage').then((m) => m.ProfilePage), PageFallback,
);
const AdminPage = routeChunk(
  () => import('@/pages/AdminPage').then((m) => m.AdminPage), PageFallback,
);

function MonitorRoute() {
  const sources = useMonitorSources();
  return <MonitorPage {...sources} />;
}

const ROUTE_PREFETCH: Record<string, () => Promise<unknown>> = {
  '/leaderboard': LeaderboardPage.preload,
  '/monitor': MonitorPage.preload,
  '/workbench': WorkbenchPage.preload,
  '/projects': ProjectsPage.preload,
  '/notices': NoticesPage.preload,
  '/join': JoinPage.preload,
  '/account': AccountPage.preload,
  '/auth/github/account': AccountPage.preload,
  '/profile': ProfilePage.preload,
  '/admin': AdminPage.preload,
};

function prefetchRoute(to: string): void {
  const load = ROUTE_PREFETCH[to];
  if (load && canPrefetchCode()) void load().catch(() => undefined);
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
      return restoreRouteScroll(saved);
    }
    window.scrollTo(0, 0);
    document.getElementById('content')?.focus({ preventScroll: true });
  }, [location.key, location.pathname, navigationType]);

  return null;
}

function Layout() {
  const { bootstrap, githubLogoutFailed } = useSession();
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
      {githubLogoutFailed && bootstrap.github_username ? (
        <p role="alert" className="notice">未能确认退出登录，请重试。当前账号可能仍处于登录状态。</p>
      ) : null}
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

// Old links may include a secret or an arbitrary return URL. Rebuild the
// destination from supported display options only, never forward the query.
function monitorTarget(params: URLSearchParams) {
  const tab = parseMonitorTab(params.get('tab'));
  const next = new URLSearchParams();
  if (tab !== 'overview') next.set('tab', tab);
  if (tab === 'models' && params.get('queue_ready') === '1') next.set('queue_ready', '1');
  return '/monitor' + (next.size ? '?' + next : '');
}

function workbenchTarget(task: string | undefined, params: URLSearchParams) {
  if (!task) return '/workbench' + directorySearch(params);
  const tab = parseWorkbenchTab(params.get('tab'));
  const next = new URLSearchParams();
  if (tab !== 'tree') next.set('tab', tab);
  // Keep an explicitly empty or dead target, so the editor can require a new
  // selection rather than acting on a different row.
  if (params.has('node')) next.set('node', params.get('node') ?? '');
  return '/workbench/' + encodeURIComponent(task) + (next.size ? '?' + next : '');
}

/** Resolves legacy hash console bookmarks (`/#live…`, `/#workbench…`, `/#invite…`, `/#admin`)
 *  to their canonical path routes while preserving invite query parameters. */
export function resolveLegacyHash(hash: string, search: string): string | null {
  if (!hash) return null;
  const params = new URLSearchParams(search);
  const queryStart = hash.indexOf('?');
  if (queryStart !== -1) {
    new URLSearchParams(hash.slice(queryStart)).forEach((value, key) => params.set(key, value));
  }
  if (/^#live(\/|$|\?)/.test(hash)) return monitorTarget(params);

  const wbMatch = /^#workbench(?:\/([^?]*))?(?:\?.*)?$/.exec(hash);
  if (wbMatch) {
    const rawTask = wbMatch[1]?.replace(/\/+$/, '') ?? '';
    if (!rawTask) return workbenchTarget(undefined, params);
    let decoded = rawTask;
    try {
      decoded = decodeURIComponent(rawTask);
    } catch {
      /* keep raw segment if percent-encoding is malformed */
    }
    return workbenchTarget(decoded, params);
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
  const { search } = useLocation();
  return <Navigate to={workbenchTarget(taskId, new URLSearchParams(search))} replace />;
}

function MonitorAliasRedirect() {
  const { search } = useLocation();
  return <Navigate to={monitorTarget(new URLSearchParams(search))} replace />;
}

function SessionLayout() {
  return (
    <SessionProvider>
      <ToastProvider>
        <ConfirmProvider>
          <SiteNoticesProvider>
            <RecentTaskProvider>
              <Layout />
            </RecentTaskProvider>
          </SiteNoticesProvider>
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
          <Route path="monitor" element={<MonitorRoute />} />
          <Route path="notices" element={<NoticesPage />} />
          <Route path="notices/:noticeId" element={<NoticePage />} />
        <Route path="workbench" element={<WorkbenchPage />} />
        <Route path="workbench/:taskId" element={<WorkbenchPage />} />
        <Route path="projects" element={<ProjectsPage />} />
        <Route path="projects/:projectId" element={<ProjectWorkbenchPage />} />
        <Route path="projects/:projectId/work/:workId" element={<ProjectWorkbenchPage />} />
        <Route path="projects/:projectId/deliveries/:deliveryId" element={<ProjectWorkbenchPage />} />
          <Route path="tasks" element={<TaskAliasRedirect />} />
          <Route path="tasks/:taskId" element={<TaskAliasRedirect />} />
          <Route path="join" element={<JoinPage />} />
          <Route path="join/form" element={<JoinPage />} />
          <Route path="auth/github/account" element={<AccountPage />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="account/tokens" element={<AccountPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="contributors/:memberId" element={<ProfilePage />} />
          <Route path="admin" element={<AdminPage />} />
          <Route path="live" element={<MonitorAliasRedirect />} />
          <Route path="status" element={<MonitorAliasRedirect />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </>
  ), { basename: basePath() || '/' });
}

export default function App() {
  const [router, setRouter] = useState<ReturnType<typeof createAppRouter> | null>(null);
  useLayoutEffect(() => {
    relocateBareAuthCallback();
    sanitizeLegacyNoticeLocation();
    const current = createAppRouter();
    setRouter(current);
    return () => current.dispose();
  }, []);
  return router && <RouterProvider router={router} useTransitions={false} />;
}
