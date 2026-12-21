/* Admin Console — full-featured operator interface aligned with all Host admin routes.
 *
 * Uses the avocado minimal design system, guards all admin requests behind
 * `session.isAdmin`, and syncs the active section with `?tab=...` via SubTabs.
 */

import { Suspense, lazy, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { hasVerifierPool, POLL_INTERVAL_MS } from '@/api/config';
import { paths, reads } from '@/api/endpoints';
import type { AdminOverview } from '@/api/types';
import { GithubMark } from '@/components/icons';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Badge, SubTabs, TabFallback, subTabPanelProps, type SubTab } from '@/components/ui';
import { formatClock } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { githubBindingState, useSession } from '@/core/session';
import '@/styles/admin.css';

export type AdminTabId = 'overview' | 'access' | 'config' | 'verifiers' | 'github' | 'goldbach';

/* Administrative panels are intentionally split by tab: opening the console
 * should not download/parse every operator surface up front. */
const loadOverviewTab = () => import('@/features/admin/OverviewTab');
const loadAccessTab = () => import('@/features/admin/AccessTab');
const loadConfigTab = () => import('@/features/admin/ConfigTab');
const loadVerifiersTab = () => import('@/features/admin/VerifiersTab');
const loadGithubTab = () => import('@/features/admin/GithubTab');
const loadGoldbachTab = () => import('@/features/admin/GoldbachTab');

const OverviewTab = lazy(() => loadOverviewTab().then((module) => ({ default: module.OverviewTab })));
const AccessTab = lazy(() => loadAccessTab().then((module) => ({ default: module.AccessTab })));
const ConfigTab = lazy(() => loadConfigTab().then((module) => ({ default: module.ConfigTab })));
const VerifiersTab = lazy(() => loadVerifiersTab().then((module) => ({ default: module.VerifiersTab })));
const GithubTab = lazy(() => loadGithubTab().then((module) => ({ default: module.GithubTab })));
const GoldbachTab = lazy(() => loadGoldbachTab().then((module) => ({ default: module.GoldbachTab })));

const ADMIN_TAB_PREFETCH: Record<AdminTabId, () => Promise<unknown>> = {
  overview: loadOverviewTab,
  access: loadAccessTab,
  config: loadConfigTab,
  verifiers: loadVerifiersTab,
  github: loadGithubTab,
  goldbach: loadGoldbachTab,
};

function prefetchAdminTab(tab: AdminTabId): void {
  void ADMIN_TAB_PREFETCH[tab]().catch(() => undefined);
}

const VALID_TABS: readonly AdminTabId[] = ['overview', 'access', 'config', 'verifiers', 'github', 'goldbach'];

function parseTab(raw: string | null): AdminTabId {
  return VALID_TABS.includes(raw as AdminTabId) ? (raw as AdminTabId) : 'overview';
}

export function AdminPage() {
  const session = useSession();
  const { bootstrap, bootstrapReady, connected, health, healthError, isAdmin, memberId, roles, authEpoch, client, setToken } = session;
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTab(searchParams.get('tab'));

  /* Brief grace window while /api/health resolves for a connected session, so
   * valid admins never see a 403 flash while expired tokens still settle into the gate. */
  const [healthTimedOut, setHealthTimedOut] = useState(false);

  useEffect(() => {
    document.title = '管理员控制台 · ProofMesh';
  }, []);

  useEffect(() => {
    if (!connected || health !== null || healthError) {
      setHealthTimedOut(false);
      return;
    }
    const timer = window.setTimeout(() => setHealthTimedOut(true), 1200);
    return () => window.clearTimeout(timer);
  }, [connected, health, healthError, authEpoch]);

  const setActiveTab = (tab: AdminTabId) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', tab);
      return next;
    });
  };

  const overviewQuery = useQuery<AdminOverview>({
    key: isAdmin ? `admin-overview:${authEpoch}` : null,
    enabled: isAdmin,
    interval: POLL_INTERVAL_MS,
    fetcher: (signal) => reads.adminOverview(client, signal),
  });

  const checkingAccess =
    !bootstrapReady || (connected && health === null && !healthTimedOut && !healthError);

  if (checkingAccess) {
    return (
      <div className="admin-page">
        <div className="page-head admin-head">
          <h1>管理员控制台</h1>
        </div>
        <div className="card skeleton-card" aria-busy="true">
          <span className="sr-only">正在核验管理员权限…</span>
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="admin-page">
        <div className="page-head admin-head">
          <h1>管理员控制台</h1>
        </div>
        {!connected && githubBindingState(bootstrap) === 'unbound' ? (
          <section className="card admin-gate" role="status">
            <h2>待绑定成员身份</h2>
            <p>已登录 GitHub。请到个人中心完成绑定，管理功能还需管理员权限。</p>
            <Link className="button button-small" to="/account">前往个人中心</Link>
          </section>
        ) : (
          <AdminAccessGate
            connected={connected}
            hasHealth={health !== null}
            memberId={memberId}
            roles={roles}
            githubEnabled={bootstrap.github_enabled}
            adminCredentialConfigured={bootstrap.admin_credential_configured}
            onSetToken={setToken}
          />
        )}
      </div>
    );
  }

  const overview = overviewQuery.data;
  const pendingGithubCount = overview?.github?.requests?.length ?? 0;
  const maintenanceOn = Boolean(overview?.maintenance?.enabled);

  const tabs: Array<SubTab<AdminTabId>> = [
    { id: 'overview', label: '总览与运维' },
    { id: 'access', label: '邀请与令牌' },
    { id: 'config', label: '公告与设置' },
    { id: 'verifiers', label: '验证节点' },
    { id: 'github', label: 'GitHub 团队', count: pendingGithubCount > 0 ? pendingGithubCount : undefined },
    { id: 'goldbach', label: 'Goldbach 同步' },
  ];

  return (
    <div className="admin-page">
      <div className="page-head admin-head">
        <div>
          <h1>管理员控制台</h1>
        </div>
        <div className="admin-head-meta">
          {maintenanceOn ? <Badge tone="pit">维护模式已开启</Badge> : null}
          {overview?.live?.runtime?.server_time ? (
            <span className="sync-status" data-state={overviewQuery.error ? 'stale' : 'live'}>
              <span className="pulse" aria-hidden="true" />
              更新于 {formatClock(overview.live.runtime.server_time)}
            </span>
          ) : null}
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={overviewQuery.refresh}
          >
            刷新
          </button>
        </div>
      </div>

      <div className="admin-tabs-bar">
        <SubTabs
          idPrefix="admin"
          label="管理员控制台分区"
          tabs={tabs}
          value={activeTab}
          onChange={setActiveTab}
          onPrefetch={prefetchAdminTab}
        />
      </div>

      <div {...subTabPanelProps('admin', activeTab)}>
        <ErrorBoundary key={activeTab} label="管理员控制台内容">
          <Suspense fallback={<TabFallback label="正在加载管理员页签…" />}>
            {activeTab === 'overview' ? (
              <OverviewTab
                overview={overview}
                loading={overviewQuery.loading}
                error={overviewQuery.error}
                onRefresh={overviewQuery.refresh}
                onSelectTab={setActiveTab}
              />
            ) : activeTab === 'access' ? (
              <AccessTab />
            ) : activeTab === 'config' ? (
              <ConfigTab
                overview={overview}
                overviewReady={overview !== null || overviewQuery.error !== null}
                overviewError={overviewQuery.error}
                onRefreshOverview={overviewQuery.refresh}
              />
            ) : activeTab === 'verifiers' ? (
              hasVerifierPool(bootstrap) ? (
                <VerifiersTab overview={overview} onRefreshOverview={overviewQuery.refresh} />
              ) : (
                <p className="hint">当前站点暂未提供独立验证节点的统计与管理功能。</p>
              )
            ) : activeTab === 'github' ? (
              <GithubTab
                overview={overview}
                overviewError={overviewQuery.error}
                onRefreshOverview={overviewQuery.refresh}
              />
            ) : (
              <GoldbachTab overview={overview} onRefreshOverview={overviewQuery.refresh} />
            )}
          </Suspense>
        </ErrorBoundary>
      </div>
    </div>
  );
}

/* ----------------------------- 403 / Auth Gate ----------------------------- */

function AdminAccessGate({
  connected,
  hasHealth,
  memberId,
  roles,
  githubEnabled,
  adminCredentialConfigured,
  onSetToken,
}: {
  connected: boolean;
  hasHealth: boolean;
  memberId: string | null;
  roles: string[];
  githubEnabled: boolean;
  adminCredentialConfigured?: boolean;
  onSetToken: (value: string) => void;
}) {
  const [tokenDraft, setTokenDraft] = useState('');

  const submitToken = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = tokenDraft.trim();
    if (!trimmed) return;
    onSetToken(trimmed);
    setTokenDraft('');
  };

  const isNonAdminMember = connected && hasHealth;

  return (
    <section className="card admin-gate" aria-labelledby="admin-gate-title">
      <div className="cluster">
        <Badge tone="pit">{isNonAdminMember ? '403 · 权限不足' : '需要管理员身份'}</Badge>
      </div>

      <h2 id="admin-gate-title">
        {isNonAdminMember ? '当前账号没有管理员权限' : '请使用管理员身份登录'}
      </h2>

      <p className="hint">
        {isNonAdminMember
          ? `已登录成员 ${memberId ?? '未知'}（角色：${roles.join('、') || '无'}），管理员控制台仅向具备 admin 角色的维护者开放。`
          : connected
            ? '当前连接凭据未能通过管理员身份校验（可能已过期或无管理权限），请切换管理员账号后重试。'
            : '管理员控制台用于集群运维、邀请码与令牌治理、公告与配置管理，需要管理员凭据才能访问。'}
      </p>

      {!githubEnabled && adminCredentialConfigured === false ? (
        <p className="notice" role="status">
          当前 Host 尚未配置管理凭据，请通过启动参数 <code>--token</code> / <code>--host-token-file</code> 或令牌名册配置 admin 身份后重启。
        </p>
      ) : null}

      {!githubEnabled ? (
        <form className="admin-gate-form" autoComplete="off" onSubmit={submitToken}>
          <label className="field">
            <span className="field-label">管理员令牌</span>
            <input
              type="password"
              className="input"
              autoComplete="off"
              placeholder="输入管理员 Bearer 令牌"
              value={tokenDraft}
              onChange={(event) => setTokenDraft(event.target.value)}
            />
          </label>
          <button type="submit" className="button button-primary button-small">
            令牌登录
          </button>
        </form>
      ) : null}

      <div className="actions">
        <Link className="button button-small" to="/">
          返回首页
        </Link>
        {githubEnabled ? (
          isNonAdminMember ? (
            <Link className="button button-small button-quiet" to="/account">
              前往个人中心
            </Link>
          ) : (
            <a className="button button-primary button-small" href={paths.githubStart()}>
              <GithubMark />
              <span>使用 GitHub 登录</span>
            </a>
          )
        ) : null}
      </div>
    </section>
  );
}
