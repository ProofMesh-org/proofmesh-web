/* Admin Console — full-featured operator interface aligned with all Host admin routes.
 *
 * Uses the avocado minimal design system, guards all admin requests behind
 * `session.isAdmin`, and syncs the active section with `?tab=...` via SubTabs.
 */

import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { canPrefetchCode, routeChunk } from '@/core/routeChunk';
import { Link, useSearchParams } from 'react-router-dom';
import {
  hasAdminControlCapability,
  hasGoldbachAdmin,
  hasPlannerFlowAdmin,
  hasVerifierPool,
  POLL_INTERVAL_MS,
} from '@/api/config';
import { errorMessage } from '@/api/client';
import { commands, paths, reads } from '@/api/endpoints';
import type { AdminOverview } from '@/api/types';
import { GithubMark } from '@/components/icons';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Badge, ConfirmProvider, SubTabs, TabFallback, subTabPanelProps, useToast, type SubTab } from '@/components/ui';
import { adminTarget, uncertainWrite } from '@/features/admin/AdminPreview';
import { readTime, useAdminRead } from '@/features/admin/useAdminRead';
import { useRetryCountdown } from '@/core/hooks';
import { isMaintenanceError } from '@/core/retry';
import { githubBindingState, useSession } from '@/core/session';
import { DraftCounter } from '@/features/admin/configDrafts';
import type { ConfigTabProps } from '@/features/admin/ConfigTab';
import type { ModelTiersTabProps } from '@/features/admin/ModelTiersTab';
import '@/styles/admin.css';

export type AdminTabId = 'overview' | 'access' | 'config' | 'verifiers' | 'github' | 'goldbach' | 'attribution' | 'models' | 'feedback';

/* Administrative panels are intentionally split by tab: opening the console
 * should not download/parse every operator surface up front. */
function AdminTabFallback() {
  return <TabFallback label="正在加载管理员页签…" />;
}

const OverviewTab = routeChunk(
  () => import('@/features/admin/OverviewTab').then((m) => m.OverviewTab), AdminTabFallback,
);
const AccessTab = routeChunk(
  () => import('@/features/admin/AccessTab').then((m) => m.AccessTab), AdminTabFallback,
);
const ConfigTab = routeChunk(
  () => import('@/features/admin/ConfigTab').then((m) => m.ConfigTab), AdminTabFallback,
);
const VerifiersTab = routeChunk(
  () => import('@/features/admin/VerifiersTab').then((m) => m.VerifiersTab), AdminTabFallback,
);
const GithubTab = routeChunk(
  () => import('@/features/admin/GithubTab').then((m) => m.GithubTab), AdminTabFallback,
);
const GoldbachTab = routeChunk(
  () => import('@/features/admin/GoldbachTab').then((m) => m.GoldbachTab), AdminTabFallback,
);
const AttributionTab = routeChunk(
  () => import('@/features/admin/AttributionTab').then((m) => m.AttributionTab), AdminTabFallback,
);

const ModelTiersTab = routeChunk<ModelTiersTabProps>(
  () => import('@/features/admin/ModelTiersTab').then((m) => m.ModelTiersTab), AdminTabFallback,
);
const FeedbackTab = routeChunk(
  () => import('@/features/admin/FeedbackTab').then((m) => m.FeedbackTab), AdminTabFallback,
);

const ADMIN_TAB_PREFETCH: Record<AdminTabId, () => Promise<unknown>> = {
  overview: OverviewTab.preload,
  access: AccessTab.preload,
  config: ConfigTab.preload,
  verifiers: VerifiersTab.preload,
  github: GithubTab.preload,
  goldbach: GoldbachTab.preload,
  attribution: AttributionTab.preload,
  models: ModelTiersTab.preload,
  feedback: FeedbackTab.preload,
};

function prefetchAdminTab(tab: AdminTabId): void {
  if (canPrefetchCode()) void ADMIN_TAB_PREFETCH[tab]().catch(() => undefined);
}

function parseTab(raw: string | null): AdminTabId {
  return raw && Object.hasOwn(ADMIN_TAB_PREFETCH, raw) ? (raw as AdminTabId) : 'overview';
}

export function AdminPage() {
  const session = useSession();
  const {
    bootstrap,
    bootstrapReady,
    connected,
    health,
    healthError,
    hostMaintenance,
    isAdmin,
    memberId,
    roles,
    authEpoch,
    client,
    setToken,
    refreshBootstrap,
    refreshHealth,
  } = session;
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = parseTab(searchParams.get('tab'));
  const hasAdminControl = hasAdminControlCapability(bootstrap);
  const showGoldbach = hasGoldbachAdmin(bootstrap);
  const goldbachBlocked = requestedTab === 'goldbach' && !showGoldbach;
  const showFeedback = hasAdminControl && hasPlannerFlowAdmin(bootstrap);
  const feedbackBlocked = requestedTab === 'feedback' && !showFeedback;
  const activeTab: AdminTabId = goldbachBlocked || feedbackBlocked ? 'overview' : requestedTab;
  const [exitingMaintenance, setExitingMaintenance] = useState(false);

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

  const setActiveTab = (tab: AdminTabId, replace = false) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', tab);
      return next;
    }, { replace });
  };

  const overviewQuery = useAdminRead<AdminOverview>({
    key: isAdmin && hasAdminControl ? JSON.stringify(['admin-overview', authEpoch, memberId]) : null,
    enabled: isAdmin && hasAdminControl,
    interval: POLL_INTERVAL_MS,
    fetcher: (signal) => reads.adminOverview(client, signal),
  });
  const overviewRetry = useRetryCountdown(overviewQuery.error);
  const canRefreshOverview = hasAdminControl && !overviewQuery.loading && !overviewRetry.blocked;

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
        {hostMaintenance ? (
          <MaintenanceRecoveryCard
            connected={connected}
            onSetToken={setToken}
            onRecover={async () => {
              try {
                const result = await commands.setMaintenance(client, false);
                if (result?.enabled !== false) throw new Error('Host 未确认维护模式已关闭。');
              } finally {
                await refreshBootstrap();
                refreshHealth();
              }
            }}
          />
        ) : !connected && githubBindingState(bootstrap) === 'unbound' ? (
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
  const maintenanceGated = hostMaintenance || isMaintenanceError(overviewQuery.error);
  const maintenanceOn = Boolean(overview?.maintenance?.enabled) || maintenanceGated;

  const exitMaintenance = async () => {
    if (exitingMaintenance) return;
    setExitingMaintenance(true);
    try {
      const result = await commands.setMaintenance(client, false);
      if (result.enabled !== false) throw new Error('Host 未确认维护模式已关闭。');
      toast.show('维护模式已关闭，正在刷新控制台…', { tone: 'success' });
      await refreshBootstrap();
      refreshHealth();
      overviewQuery.refresh();
    } catch (err) {
      if (uncertainWrite(err)) {
        toast.show('关闭维护的结果尚未确认，正在重新读取站点状态。', { tone: 'error' });
        void refreshBootstrap();
        refreshHealth();
        overviewQuery.refresh();
      } else {
        toast.show(`关闭维护模式失败：${errorMessage(err)}`, { tone: 'error' });
      }
    } finally {
      setExitingMaintenance(false);
    }
  };

  const tabs: Array<SubTab<AdminTabId>> = [
    { id: 'overview', label: '总览与运维' },
    { id: 'access', label: '成员令牌' },
    { id: 'config', label: '公告与设置' },
    { id: 'verifiers', label: '验证节点' },
    { id: 'github', label: 'GitHub 团队' },
    ...(showFeedback ? [{ id: 'feedback' as const, label: '反馈与审核' }] : []),
    ...(showGoldbach ? [{ id: 'goldbach' as const, label: 'Goldbach 同步' }] : []),
    { id: 'attribution', label: '归属更正' },
    { id: 'models', label: '模型目录' },
  ];

  return (
    <div className="admin-page">
      <div className="page-head admin-head">
        <div>
          <h1>管理员控制台</h1>
        </div>
        <div className="admin-head-meta">
          {maintenanceOn ? <Badge tone="pit">维护模式已开启</Badge> : null}
          {hasAdminControl && (overview || overviewQuery.error) ? (
            <span className="sync-status" data-state={overviewQuery.error ? 'stale' : 'live'}>
              <span className="pulse" aria-hidden="true" />
              {overview ? `总览读取于 ${readTime(overviewQuery.updatedAt)}` : '总览读取失败'}
              {overview && overviewQuery.error ? ' · 刷新失败，显示上次数据' : null}
            </span>
          ) : null}
          {hasAdminControl ? (
            <button
              type="button"
              className="button button-small button-quiet"
              disabled={!canRefreshOverview}
              onClick={overviewQuery.refresh}
            >
              {overviewRetry.blocked ? `${overviewRetry.remainingSeconds} 秒后可刷新总览` : activeTab === 'verifiers' ? '刷新总览' : '刷新'}
            </button>
          ) : (
            <Badge tone="muted">管理控制面未启用</Badge>
          )}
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

      {goldbachBlocked ? (
        <p className="field-hint" role="status">
          当前站点未启用 Goldbach 同步能力组，已返回总览页。
        </p>
      ) : null}
      {feedbackBlocked ? (
        <p className="field-hint" role="status">当前站点未启用反馈与审核，已返回总览页。</p>
      ) : null}

      {maintenanceGated ? (
        <section className="card admin-callout" role="status" aria-label="维护模式恢复">
          <div className="admin-callout-body">
            <strong>Host 当前处于维护模式（503 host_maintenance）</strong>
            <span className="hint">关闭后将恢复 <bdi>{adminTarget()}</bdi> 的任务派发和写操作。</span>
          </div>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={exitingMaintenance}
            onClick={() => void exitMaintenance()}
          >
            {exitingMaintenance ? '正在关闭…' : '关闭维护模式'}
          </button>
        </section>
      ) : null}

      {hasAdminControl && (
        <ConfirmProvider key={`${authEpoch}:${memberId}`}>
          <ConfigPanel
            active={activeTab === 'config'}
            overview={overview}
            overviewReady={overview !== null || overviewQuery.error !== null}
            overviewError={overviewQuery.error}
            onRefreshOverview={overviewQuery.refresh}
          />
        </ConfirmProvider>
      )}

      {(!hasAdminControl || activeTab !== 'config') && (
        <div {...subTabPanelProps('admin', activeTab)}>
          <ErrorBoundary key={`${authEpoch}:${memberId}:${activeTab}`} label="管理员控制台内容">
            <ConfirmProvider>
              <Suspense fallback={<TabFallback label="正在加载管理员页签…" />}>
              {activeTab === 'verifiers' ? (
                hasVerifierPool(bootstrap) ? (
                  <VerifiersTab
                    overview={overview}
                    onRefreshOverview={canRefreshOverview ? overviewQuery.refresh : undefined}
                    overviewStale={Boolean(overviewQuery.error)}
                  />
                ) : (
                  <section className="card empty-state" role="status">
                    <p className="hint">当前站点暂未提供独立验证节点的统计与管理功能。</p>
                    {hasAdminControl && (
                      <button type="button" className="button button-small" onClick={() => setActiveTab('overview')}>
                        返回管理总览
                      </button>
                    )}
                  </section>
                )
              ) : !hasAdminControl ? (
                <section className="card empty-state" role="status">
                  <p>
                    当前 Host 未启用管理控制面能力组（admin-control），无法使用管理总览、成员令牌、公告设置、GitHub 团队与归属更正功能。
                  </p>
                  <p className="hint">
                    如需开启管理控制面，请在 Host 配置的 PROOFMESH_CAPABILITIES 中加入 admin-control 后重启服务。
                  </p>
                  {hasVerifierPool(bootstrap) && (
                    <button type="button" className="button button-small" onClick={() => setActiveTab('verifiers')}>
                      查看验证节点
                    </button>
                  )}
                </section>
              ) : activeTab === 'overview' ? (
                <OverviewTab
                  overview={overview}
                  loading={overviewQuery.loading}
                  error={overviewQuery.error}
                  onRefresh={overviewQuery.refresh}
                  onSelectTab={setActiveTab}
                />
              ) : activeTab === 'access' ? (
                <AccessTab />
              ) : activeTab === 'github' ? (
                <GithubTab
                  key={`${authEpoch}:${memberId}`}
                  overview={overview}
                  overviewError={overviewQuery.error}
                  onRefreshOverview={overviewQuery.refresh}
                />
              ) : activeTab === 'models' ? (
                <ModelTiersTab
                  key={authEpoch}
                  overview={overview}
                  overviewUpdatedAt={overviewQuery.updatedAt}
                  overviewError={overviewQuery.error}
                  onRefreshOverview={overviewQuery.refresh}
                />
              ) : activeTab === 'feedback' && showFeedback ? (
                <FeedbackTab key={`${authEpoch}:${memberId}`} onRefreshOverview={overviewQuery.refresh} />
              ) : activeTab === 'goldbach' && showGoldbach ? (
                <GoldbachTab overview={overview} onRefreshOverview={overviewQuery.refresh} />
              ) : activeTab === 'attribution' ? (
                <AttributionTab key={authEpoch} />
              ) : null}
              </Suspense>
            </ConfirmProvider>
          </ErrorBoundary>
        </div>
      )}
    </div>
  );
}

// Only keep unsaved config forms mounted. Other panels may contain secrets.
function ConfigPanel(props: ConfigTabProps) {
  const [draftCount, setDraftCount] = useState(0);
  if (!props.active && !draftCount) return null;
  return (
    <DraftCounter.Provider value={setDraftCount}>
      {draftCount > 0 && (
        <p className="notice" role="status">
          公告与设置有 {draftCount} 项未保存。切换控制台页签会保留草稿，离开控制台或切换身份将清除草稿。
        </p>
      )}
      <div {...subTabPanelProps('admin', 'config')} hidden={!props.active}>
        <ErrorBoundary label="管理员控制台内容">
          <Suspense fallback={<TabFallback label="正在加载管理员页签…" />}>
            <ConfigTab {...props} />
          </Suspense>
        </ErrorBoundary>
      </div>
    </DraftCounter.Provider>
  );
}

/* ------------------------ Maintenance Recovery Card ------------------------ */

function MaintenanceRecoveryCard({
  connected,
  onSetToken,
  onRecover,
}: {
  connected: boolean;
  onSetToken: (value: string) => void;
  onRecover: () => Promise<void>;
}) {
  const toast = useToast();
  const [tokenDraft, setTokenDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleDisable = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (busy) return;
    const trimmed = tokenDraft.trim();
    if (trimmed) {
      onSetToken(trimmed);
      setTokenDraft('');
    }
    setBusy(true);
    setError('');
    try {
      await onRecover();
      toast.show('维护模式已关闭，正在恢复控制台…', { tone: 'success' });
    } catch (caught) {
      const msg = uncertainWrite(caught) ? '关闭维护的结果尚未确认，已请求重新读取站点状态。' : errorMessage(caught);
      setError(msg);
      toast.show(msg, { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card admin-gate" aria-labelledby="admin-maintenance-recovery-title">
      <div className="cluster">
        <Badge tone="pit">503 · 维护模式</Badge>
      </div>
      <h2 id="admin-maintenance-recovery-title">维护模式恢复</h2>
      <p className="hint">
        当前 Host 已开启维护模式（<code>host_maintenance</code>），除维护开关外的所有接口均返回 503，无法预检管理员身份。
        关闭后将恢复 <bdi>{adminTarget()}</bdi> 的任务派发和写操作。
        {connected
          ? '请直接点击下方按钮使用当前管理员会话或令牌关闭维护模式。'
          : '如果你当前浏览器保留了管理员登录态（Cookie）可直接关闭，或输入管理员 Bearer 令牌后关闭。'}
      </p>

      <form className="admin-gate-form" autoComplete="off" onSubmit={(event) => void handleDisable(event)}>
        {!connected ? (
          <label className="field">
            <span className="field-label">管理员令牌（可选，已有 GitHub 管理员会话可留空）</span>
            <input
              type="password"
              className="input"
              autoComplete="off"
              placeholder="输入管理员 Bearer 令牌"
              disabled={busy}
              value={tokenDraft}
              onChange={(event) => setTokenDraft(event.target.value)}
            />
          </label>
        ) : null}
        <button type="submit" className="button button-primary button-small" disabled={busy}>
          {busy ? '正在关闭…' : '关闭维护模式'}
        </button>
      </form>

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="actions">
        <Link className="button button-small" to="/">
          返回首页
        </Link>
      </div>
    </section>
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
