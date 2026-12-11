/* Session: credential, deployment feature flags, and host identity.
 *
 * The Engine rendered these facts into the HTML (github mode, installer origin,
 * tokenless workbench, ...). A static client resolves them once at boot from
 * GET /api/web/bootstrap, with endpoint probes as a graceful fallback. This is
 * the one place where the frontend assumes backend behaviour that the Engine
 * only offered through server-side rendering.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiClient, errorMessage } from '@/api/client';
import { paths, reads } from '@/api/endpoints';
import { TOKEN_LIFETIME_MS, apiBase, tokenStorageKey, type ModelCatalog } from '@/api/config';
import type { BootstrapResponse, HostHealth } from '@/api/types';
import { POLL_INTERVAL_MS } from '@/api/config';
import { useQuery } from './hooks';

const VERIFIER_ROLES = ['verifier', 'trusted_verifier', 'draft_verifier'];

export interface SessionValue {
  bootstrap: BootstrapResponse;
  bootstrapReady: boolean;
  bootstrapError: string | null;
  token: string;
  hasToken: boolean;
  connected: boolean;
  authEpoch: number;
  client: ApiClient;
  health: HostHealth | null;
  healthError: Error | null;
  role: string | null;
  roles: string[];
  memberId: string | null;
  isAdmin: boolean;
  isVerifierRole: boolean;
  canOpenWorkbench: boolean;
  identity: string;
  modelOptions: string[];
  setToken: (value: string) => void;
  forgetToken: () => void;
  signOutGithub: () => Promise<void>;
  logoutError: string | null;
  refreshHealth: () => void;
  reloadBootstrap: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}

export function useApi(): ApiClient {
  return useSession().client;
}

export function readStoredToken(): string {
  try {
    const raw = localStorage.getItem(tokenStorageKey());
    if (!raw) return '';
    const record = JSON.parse(raw) as { token?: unknown; expiresAt?: unknown };
    const now = Date.now();
    if (
      record &&
      typeof record.token === 'string' &&
      Number.isSafeInteger(record.expiresAt) &&
      (record.expiresAt as number) > now &&
      (record.expiresAt as number) <= now + TOKEN_LIFETIME_MS
    ) {
      return record.token;
    }
    localStorage.removeItem(tokenStorageKey());
  } catch {
    /* storage may be disabled */
  }
  return '';
}

export function writeStoredToken(value: string): void {
  try {
    if (value) {
      localStorage.setItem(
        tokenStorageKey(),
        JSON.stringify({ token: value, expiresAt: Date.now() + TOKEN_LIFETIME_MS }),
      );
    } else {
      localStorage.removeItem(tokenStorageKey());
    }
  } catch {
    /* the console also works with storage disabled */
  }
}

/** Development convenience: `?token=…` seeds the credential before first paint so a
 *  deep link can be opened without typing it. Production builds ignore it.
 *  Runs in module scope (main.tsx) so it never remounts the views. */
export function seedDevToken(): void {
  if (!import.meta.env.DEV || typeof location === 'undefined') return;
  const url = new URL(location.href);
  const seeded = url.searchParams.get('token');
  if (!seeded) return;
  writeStoredToken(seeded);
  url.searchParams.delete('token');
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

export const BOOTSTRAP_DEFAULTS: BootstrapResponse = {
  github_enabled: false,
  github_username: null,
  github_bound: false,
  installer_origin: null,
  remote_verifier: false,
  tokenless_workbench: false,
  metacognition: false,
  admin_credential_configured: true,
};

export async function resolveBootstrap(client: ApiClient): Promise<BootstrapResponse> {
  const pre = window.__PROOFMESH_CONFIG__?.bootstrap;
  if (pre) return { ...BOOTSTRAP_DEFAULTS, ...pre };
  try {
    const data = await reads.bootstrap(client);
    return { ...BOOTSTRAP_DEFAULTS, ...data };
  } catch {
    /* The Host predates /api/web/bootstrap: fall back to /api/runtime and public probes. */
  }
  const [runtimeInfo, catalog, snapshot] = await Promise.all([
    reads.runtime(client).catch(() => null),
    reads.modelTiers(client).catch(() => null),
    reads.clusterLive(client, true).catch(() => null),
  ]);
  /* Skip /auth/github/session when /api/runtime explicitly reports GitHub login disabled. */
  const session =
    runtimeInfo?.github_login === false
      ? null
      : await reads.githubSession(client).catch(() => null);
  const verifiers = (snapshot as { online?: { verifiers?: { verifier_mode?: string; mode?: string } } } | null)
    ?.online?.verifiers;
  const liveRuntime = (snapshot as { runtime?: { version?: string } } | null)?.runtime;
  const inferredOrigin =
    runtimeInfo?.client_artifacts_hosted
      ? apiBase() || (typeof location !== 'undefined' ? location.origin : null)
      : null;
  return {
    ...BOOTSTRAP_DEFAULTS,
    github_enabled: runtimeInfo ? Boolean(runtimeInfo.github_login) : session !== null,
    github_username: session?.login ?? null,
    github_bound: Boolean(session?.bound),
    installer_origin: inferredOrigin,
    remote_verifier: (runtimeInfo?.verifier_mode ?? verifiers?.verifier_mode ?? verifiers?.mode) === 'remote',
    tokenless_workbench: runtimeInfo ? !runtimeInfo.auth_required : false,
    metacognition: Boolean(runtimeInfo?.metacognition),
    version: runtimeInfo?.version ?? liveRuntime?.version,
    model_catalog: catalog,
  };
}

function catalogOptions(catalog: ModelCatalog | null | undefined): string[] {
  if (!catalog?.tiers) return [];
  const names: string[] = [];
  for (const group of Object.values(catalog.tiers)) {
    if (Array.isArray(group.models)) names.push(...group.models);
  }
  return [...new Set(names.filter((name) => typeof name === 'string' && name))];
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string>(() => readStoredToken());
  const [authEpoch, setAuthEpoch] = useState(0);
  const [bootstrap, setBootstrap] = useState<BootstrapResponse>(() => {
    const pre = window.__PROOFMESH_CONFIG__?.bootstrap;
    return { ...BOOTSTRAP_DEFAULTS, ...(pre || {}) };
  });
  const [bootstrapReady, setBootstrapReady] = useState(Boolean(window.__PROOFMESH_CONFIG__?.bootstrap));
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [modelCatalog, setModelCatalog] = useState<ModelCatalog | null>(
    window.__PROOFMESH_CONFIG__?.bootstrap?.model_catalog ?? null,
  );
  const bootstrapRequestRef = useRef(0);
  const githubSessionRequestRef = useRef(0);
  const githubIdentityRef = useRef(
    `${bootstrap.github_username ?? ''}:${bootstrap.github_bound ? 'bound' : 'unbound'}`,
  );
  const [logoutError, setLogoutError] = useState<string | null>(null);

  const tokenRef = useRef(token);
  tokenRef.current = token;

  const client = useMemo(
    () =>
      new ApiClient(
        () => tokenRef.current,
        () => {
          /* 401 on a stored token: keep it so the user can see the error, the
             Engine behaved the same and only refreshed the GitHub login chip. */
        },
      ),
    [],
  );

  const refreshBootstrap = useCallback(() => {
    const requestId = ++bootstrapRequestRef.current;
    setBootstrapReady(false);
    resolveBootstrap(client)
      .then((resolved) => {
        if (requestId !== bootstrapRequestRef.current) return;
        setBootstrap(resolved);
        setBootstrapError(null);
        if (resolved.model_catalog) setModelCatalog(resolved.model_catalog);
        if (resolved.github_username && tokenRef.current) {
          writeStoredToken('');
          tokenRef.current = '';
          setTokenState('');
          client.invalidate();
          setAuthEpoch((epoch) => epoch + 1);
        }
      })
      .catch((error) => {
        if (requestId === bootstrapRequestRef.current) setBootstrapError(errorMessage(error));
      })
      .finally(() => {
        if (requestId === bootstrapRequestRef.current) setBootstrapReady(true);
      });
  }, [client]);

  useEffect(() => {
    refreshBootstrap();
  }, [refreshBootstrap]);

  const setToken = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      const changed = trimmed !== tokenRef.current;
      tokenRef.current = trimmed;
      setTokenState(trimmed);
      writeStoredToken(trimmed);
      if (changed) {
        client.invalidate();
        setAuthEpoch((epoch) => epoch + 1);
      }
    },
    [client],
  );

  const forgetToken = useCallback(() => setToken(''), [setToken]);

  const refreshGithubSession = useCallback(async () => {
    if (!bootstrap.github_enabled) return;
    const requestId = ++githubSessionRequestRef.current;
    try {
      const session = await reads.githubSession(client, { noCache: true });
      if (requestId !== githubSessionRequestRef.current) return;
      const login = typeof session.login === 'string' ? session.login : null;
      const bound = Boolean(session.bound);
      const identityKey = `${login ?? ''}:${bound ? 'bound' : 'unbound'}`;
      const identityChanged = identityKey !== githubIdentityRef.current;
      githubIdentityRef.current = identityKey;
      setBootstrap((current) => ({
        ...current,
        github_username: login,
        github_bound: bound,
      }));
      let authChanged = identityChanged;
      if (login && tokenRef.current) {
        writeStoredToken('');
        tokenRef.current = '';
        setTokenState('');
        authChanged = true;
      }
      if (authChanged) {
        client.invalidate();
        setAuthEpoch((epoch) => epoch + 1);
      }
    } catch {
      /* GitHub login can be disabled or unavailable on older Hosts. */
    }
  }, [bootstrap.github_enabled, client]);

  useEffect(() => {
    if (!bootstrapReady) return;
    // Refresh immediately so server-rendered bootstrap identity cannot go stale
    // between a callback redirect and the first client render.
    void refreshGithubSession();
    const refresh = () => void refreshGithubSession();
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      githubSessionRequestRef.current += 1;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [refreshGithubSession, bootstrapReady]);

  const connected = Boolean(bootstrap.github_bound || token);

  const healthQuery = useQuery<HostHealth>({
    key: `health:${connected ? 'auth' : 'anon'}:${authEpoch}`,
    enabled: connected,
    interval: POLL_INTERVAL_MS,
    fetcher: () => reads.health(client),
  });

  const health = healthQuery.data;

  const signOutGithub = useCallback(async () => {
    setLogoutError(null);
    try {
      await client.post(paths.githubLogout(), {});
    } catch (error) {
      // Keep the live identity and credentials when the Host rejects logout.
      const message = errorMessage(error);
      setLogoutError(message);
      throw error;
    }
    writeStoredToken('');
    tokenRef.current = '';
    setTokenState('');
    client.invalidate();
    githubIdentityRef.current = ':unbound';
    setBootstrap((current) => ({ ...current, github_username: null, github_bound: false }));
    setAuthEpoch((epoch) => epoch + 1);
    location.replace('/');
  }, [client]);

  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    reads
      .modelTiers(client)
      .then((catalog) => {
        if (!cancelled) setModelCatalog(catalog as ModelCatalog);
      })
      .catch(() => {
        /* the datalist is optional */
      });
    return () => {
      cancelled = true;
    };
  }, [client, connected, authEpoch]);

  const roles = health?.roles?.length ? health.roles : health?.role ? [health.role] : [];
  const role = health?.role ?? null;
  const memberId = health?.member_id ?? null;
  const isAdmin = roles.includes('admin');
  const isVerifierRole = Boolean(role && VERIFIER_ROLES.includes(role));
  const identity = connected
    ? [roles.join('+'), memberId, health?.backend].filter(Boolean).join(' · ')
    : '访客';

  const value = useMemo<SessionValue>(
    () => ({
      bootstrap,
      bootstrapReady,
      bootstrapError,
      token,
      hasToken: Boolean(token),
      connected,
      authEpoch,
      client,
      health,
      healthError: healthQuery.error,
      role,
      roles,
      memberId,
      isAdmin,
      isVerifierRole,
      canOpenWorkbench: connected || bootstrap.tokenless_workbench,
      identity,
      modelOptions: catalogOptions(modelCatalog),
      setToken,
      forgetToken,
      signOutGithub,
      logoutError,
      refreshHealth: healthQuery.refresh,
      reloadBootstrap: refreshBootstrap,
    }),
    [
      bootstrap,
      bootstrapReady,
      bootstrapError,
      token,
      connected,
      authEpoch,
      client,
      health,
      healthQuery.error,
      healthQuery.refresh,
      role,
      roles,
      memberId,
      isAdmin,
      isVerifierRole,
      identity,
      modelCatalog,
      setToken,
      forgetToken,
      signOutGithub,
      logoutError,
      refreshBootstrap,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/* --------------------------- capability helpers --------------------------- */

export function hasVerifierRole(role: string | null | undefined): boolean {
  return Boolean(role && VERIFIER_ROLES.includes(role));
}

/** Engine `canManageTask`: planners and admins manage policy; owners manage theirs. */
export function canManageTask(
  task: { owner_planner?: string | null } | null | undefined,
  health: HostHealth | null,
  memberId?: string | null,
): boolean {
  if (!health) return false;
  if (health.role === 'admin') return true;
  if (health.role !== 'planner') return false;
  const owner = task?.owner_planner ?? null;
  if (!owner) return true;
  return owner === (memberId ?? health.member_id);
}

/**
 * 提案审批（「采纳重拆 / 拒绝」）入口是否可见。
 *
 * BRK-5：Engine 把 `allow_agent_approve_replan` 改名为
 * `planner_can_approve_replan`，且没有留别名。客户端优先读新字段，并在一个
 * 版本内回退到旧字段，避免滚动升级期间（新控制台 + 旧 Host）静默丢失入口。
 * 两个字段都缺时按 false 处理，不报错。
 */
export function canApproveProposals(health: HostHealth | null | undefined): boolean {
  if (!health) return false;
  return Boolean(
    health.role === 'admin' ||
      health.member_id === null ||
      (health.planner_can_approve_replan ?? health.allow_agent_approve_replan ?? false),
  );
}

/** Engine `canOpenWorkbench` also honours the tokenless-workbench deployment flag. */
export function workbenchAllowed(connected: boolean, tokenless: boolean): boolean {
  return connected || tokenless;
}
