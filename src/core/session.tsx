/* Session: credential, deployment facts and caller identity.
 *
 * Two sign-in modes, both decided by the Host:
 *   - GitHub OAuth (cookie session). `/auth/github/start` begins the flow and the
 *     Host lands the browser on `GET /auth/github/account#welcome`.
 *   - Member token (Hosts with GitHub login disabled), stored per Host in
 *     localStorage for at most TOKEN_LIFETIME_MS and sent as a Bearer header.
 *
 * Deployment facts are resolved once at boot from GET /api/web/bootstrap, with
 * public endpoint probes as a fallback for Hosts that do not serve it.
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
import { ApiClient, ApiError } from '@/api/client';
import {
  TOKEN_LIFETIME_MS,
  POLL_INTERVAL_MS,
  apiBase,
  hasPlannerCapability,
  injectedConfig,
  tokenStorageKey,
} from '@/api/config';
import { commands, isAdminPath, isGithubAccountPath, isSessionProbePath, reads, type Reader } from '@/api/endpoints';
import type { BootstrapResponse, HostHealth } from '@/api/types';
import { withBase } from './base';
import { hasUnsavedDrafts } from './chunkRecovery';
import { isAbortError, useQuery } from './hooks';
import { isMaintenanceError } from './retry';
import { isVerifierOnlyRoles } from './roles';

/** Access decisions stay stable when a probe only changes loading or returns
 *  a fresh copy of the same identity. Keep the full probe in useSession(). */
export interface SessionAccess {
  bootstrap: BootstrapResponse;
  /** False until the deployment facts are known; auth UI waits for it (#66). */
  bootstrapReady: boolean;
  /** Signed in through a bound GitHub session or a member token. */
  connected: boolean;
  /** Bumps on every credential change the user makes. */
  authEpoch: number;
  client: ApiClient;
  /** An authenticated session must first resolve an identity for the current credential. */
  rolesReady: boolean;
  healthFailed: boolean;
  memberId: string | null;
  hostCredential: boolean;
  isAdmin: boolean;
  /** Planner or admin: may manage tasks, nodes and proposals. */
  isPlanner: boolean;
  isProver: boolean;
  verifierOnly: boolean;
  canCreateTask: boolean;
  /** Connected callers, or anyone when the Host allows a tokenless workbench. */
  canOpenWorkbench: boolean;
  /** Re-resolves deployment capabilities in place without resetting bootstrapReady. */
  refreshBootstrap: () => Promise<void>;
  /** Recheck just the live view flags. A failed probe must not enable full reads. */
  recheckLiveCapabilities: (isCurrent: () => boolean) => Promise<void>;
}

export interface SessionValue extends SessionAccess {
  token: string;
  /** Alias of `connected`: the caller has a member identity on this Host. */
  isAuthenticated: boolean;
  /** Caller identity from GET /api/health (only fetched while connected). */
  health: HostHealth | null;
  /** True while the initial or refreshed GET /api/health request is in flight. */
  healthLoading: boolean;
  /** Latest GET /api/health error while connected, if any. */
  healthError: Error | null;
  /** True when the Host is actively gating requests with 503 `host_maintenance`. */
  hostMaintenance: boolean;
  /** Re-runs GET /api/health after invalidating the client's response cache. */
  refreshHealth: () => void;
  /** Roles of the caller (empty while anonymous or before /api/health answers). */
  roles: string[];
  isVerifier: boolean;
  /** False when a member declined to discard edits during a credential change. */
  setToken: (value: string) => boolean;
  signOutGithub: () => Promise<void>;
  githubLogoutFailed: boolean;
  /** Re-resolves the deployment facts in place (no reset of `bootstrapReady`, #66). */
  refreshBootstrap: () => Promise<void>;
}

const VERIFIER_ROLES = ['verifier', 'trusted_verifier', 'draft_verifier'];
/* Keep the health deadline below the 15s poll cadence so a failing poll can
 * surface its error instead of being superseded before the timeout fires. */
const HEALTH_TIMEOUT_MS = 8_000;
const LIVE_RECHECK_MS = 60_000;

const SessionContext = createContext<SessionValue | null>(null);

const SessionAccessContext = createContext<SessionAccess | null>(null);

export function useSessionAccess(): SessionAccess {
  const value = useContext(SessionAccessContext);
  if (!value) throw new Error('useSessionAccess must be used inside <SessionProvider>');
  return value;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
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
    /* the site also works with storage disabled */
  }
}

/** Development convenience: `?token=…` seeds the credential before first paint.
 *  Production builds ignore it. */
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
};

export type GithubBindingState = 'anonymous' | 'unbound' | 'bound';

/** Distinguish a GitHub OAuth login from a usable ProofMesh member identity. */
export function githubBindingState(
  bootstrap: Pick<BootstrapResponse, 'github_username' | 'github_bound'>,
): GithubBindingState {
  if (bootstrap.github_bound) return 'bound';
  return bootstrap.github_username ? 'unbound' : 'anonymous';
}

function isCapabilityList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isBootstrapPayload(value: unknown): value is Partial<BootstrapResponse> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.github_enabled !== 'boolean') return false;
  if ('project_api' in record && record.project_api !== 'v4' && record.project_api !== 'legacy') return false;
  if ('capabilities' in record && !isCapabilityList(record.capabilities)) return false;
  if (
    'github_username' in record
    && record.github_username !== null
    && typeof record.github_username !== 'string'
  ) {
    return false;
  }
  if ('github_bound' in record && typeof record.github_bound !== 'boolean') return false;
  if (
    'installer_origin' in record
    && record.installer_origin !== null
    && typeof record.installer_origin !== 'string'
  ) {
    return false;
  }
  if (
    'installer_channel' in record
    && record.installer_channel !== null
    && record.installer_channel !== 'dev'
    && record.installer_channel !== 'stable'
  ) {
    return false;
  }
  for (const field of ['tokenless_workbench', 'remote_verifier', 'metacognition'] as const) {
    if (field in record && typeof record[field] !== 'boolean') return false;
  }
  if (
    'version' in record
    && record.version !== null
    && record.version !== undefined
    && typeof record.version !== 'string'
  ) {
    return false;
  }
  return true;
}

export async function resolveBootstrap(client: ApiClient, useInjected = true): Promise<BootstrapResponse> {
  const injected = injectedConfig().bootstrap;
  if (useInjected && injected) return { ...BOOTSTRAP_DEFAULTS, ...injected };
  const fresh: Reader = {
    get: (path, options) => client.get(path, { ...options, noCache: true }),
  };
  try {
    const payload: unknown = await reads.bootstrap(fresh);
    if (isBootstrapPayload(payload)) return { ...BOOTSTRAP_DEFAULTS, ...payload };
  } catch (error) {
    if (isMaintenanceError(error)) return { ...BOOTSTRAP_DEFAULTS, maintenance: true };
    /* The Host does not serve /api/web/bootstrap to this caller: probe instead. */
  }
  let runtimeMaintenance = false;
  const runtime = await reads.runtime(fresh).catch((error) => {
    if (isMaintenanceError(error)) runtimeMaintenance = true;
    return null;
  });
  if (runtimeMaintenance) return { ...BOOTSTRAP_DEFAULTS, maintenance: true };
  /* Skip /auth/github/session when /api/runtime explicitly reports GitHub login disabled. */
  const session =
    runtime?.github_login === false ? null : await reads.githubSession(fresh).catch(() => null);
  const installerOrigin = typeof runtime?.installer_origin === 'string'
    ? runtime.installer_origin
    : runtime?.client_artifacts_hosted
      ? apiBase() || (typeof location !== 'undefined' ? location.origin : null)
      : null;
  const installerChannel = runtime?.installer_channel;
  const caps = isCapabilityList(runtime?.capabilities) ? runtime.capabilities : undefined;
  const githubEnabled = runtime ? Boolean(runtime.github_login) : session !== null;
  return {
    ...BOOTSTRAP_DEFAULTS,
    github_enabled: githubEnabled,
    github_device_pat: githubEnabled,
    github_username: session?.login ?? null,
    github_bound: Boolean(session?.bound),
    installer_origin: installerOrigin,
    ...(installerChannel === 'dev' || installerChannel === 'stable' || installerChannel === null
      ? { installer_channel: installerChannel }
      : {}),
    version: runtime?.version,
    ...(caps ? { capabilities: caps } : {}),
    ...(caps?.includes('projects') ? { project_api: 'v4' as const } : {}),
    remote_verifier: runtime?.verifier_mode === 'remote',
    tokenless_workbench: runtime ? runtime.auth_required === false : false,
    metacognition: Boolean(runtime?.metacognition),
    ...(runtime?.maintenance ? { maintenance: true } : {}),
  };
}

/** Roles reported by /api/health, tolerating Hosts that only send `role`. */
export function healthRoles(health: HostHealth | null | undefined): string[] {
  if (!health) return [];
  if (Array.isArray(health.roles) && health.roles.length) return health.roles;
  return health.role ? [health.role] : [];
}

function healthRoleSignature(health: HostHealth | null | undefined): string {
  if (!health) return '';
  const role = typeof health.role === 'string' ? health.role : '';
  const roles = [...new Set(healthRoles(health))].sort().join(',');
  return `${role}|${roles}`;
}

function isHealthAdmin(health: HostHealth | null | undefined): boolean {
  if (!health) return false;
  const roles = healthRoles(health);
  // Host credentials have primary role planner and no named member.
  const hostAdmin = health.role === 'planner' && health.member_id === null;
  return roles.includes('admin') || hostAdmin;
}

/** Whether Web Console proposal review controls apply (admins, the Host itself,
 *  or human planners via Web Console; MCP `allow_agent_approve_replan` is permanently
 *  `false` on v4.2+ Hosts per DEC-33 Option A). */
export function canApproveProposals(health: HostHealth | null | undefined): boolean {
  if (!health?.member_id?.trim()) return false;
  const roles = healthRoles(health);
  return Boolean(
    roles.includes('admin') ||
      (roles.includes('planner') && (health.planner_can_approve_replan ?? health.allow_agent_approve_replan ?? false)),
  );
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string>(() => {
    /* A bound injected GitHub session supersedes a leftover member token on the
       very first render (#66); an unbound GitHub cookie must not wipe a valid
       localStorage Bearer token. */
    if (injectedConfig().bootstrap?.github_bound) {
      writeStoredToken('');
      return '';
    }
    return readStoredToken();
  });
  const [authEpoch, setAuthEpoch] = useState(0);
  const [bootstrap, setBootstrap] = useState<BootstrapResponse>(() => ({
    ...BOOTSTRAP_DEFAULTS,
    ...(injectedConfig().bootstrap || {}),
  }));
  const [bootstrapReady, setBootstrapReady] = useState(Boolean(injectedConfig().bootstrap));
  /** Drops stale admin health after an admin 403 until /api/health re-confirms roles. */
  const [healthInvalidated, setHealthInvalidated] = useState(false);

  const tokenRef = useRef(token);
  tokenRef.current = token;
  const connectedRef = useRef(false);
  const admin403InFlightRef = useRef(false);
  const admin403CooldownUntilRef = useRef(0);
  const healthEpochRef = useRef(0);
  const sessionInvalidationSeqRef = useRef(0);
  const unauthorizedHandlerRef = useRef<(status: number, path: string) => void>(() => {});

  /* Non-probe 401 responses invalidate expired credentials; admin 403 responses
     drop stale admin access and revalidate /api/health without wiping a valid
     member session. Ordinary resource 403s keep the session intact. */
  const client = useMemo(
    () =>
      new ApiClient(
        () => tokenRef.current,
        (status, path) => unauthorizedHandlerRef.current(status, path),
      ),
    [],
  );

  const bootstrapSequence = useRef(0);
  const previousBootstrap = useRef(bootstrap);
  const loadBootstrap = useCallback(async (initial: boolean) => {
    const sequence = ++bootstrapSequence.current;
    const invalidationSeq = sessionInvalidationSeqRef.current;
    try {
      const resolved = await resolveBootstrap(client, initial);
      if (sequence !== bootstrapSequence.current) return;
      const invalidatedDuringLoad = invalidationSeq !== sessionInvalidationSeqRef.current;
      if (invalidatedDuringLoad && !initial) return;
      const effective = invalidatedDuringLoad
        ? { ...resolved, github_bound: false, github_username: null }
        : resolved;
      const previous = previousBootstrap.current;
      previousBootstrap.current = effective;
      const clearsToken = Boolean(effective.github_bound && tokenRef.current);
      const changed = previous.github_username !== effective.github_username
        || previous.github_bound !== effective.github_bound || clearsToken;
      // Invalidate at commit time, including reads started while joining.
      if (changed || !initial) client.invalidate();
      if (changed) {
        healthEpochRef.current += 1;
        admin403InFlightRef.current = false;
        admin403CooldownUntilRef.current = 0;
        setHealthInvalidated(false);
      }
      // Binding changes the connected query keys. Keep the refreshed card for the same account.
      if (clearsToken || (!initial && previous.github_username !== effective.github_username)) {
        setAuthEpoch((epoch) => epoch + 1);
      }
      if (clearsToken) {
        writeStoredToken('');
        tokenRef.current = '';
        setTokenState('');
      }
      setBootstrap(effective);
    } finally {
      if (sequence === bootstrapSequence.current) setBootstrapReady(true);
    }
  }, [client]);

  useEffect(() => {
    void loadBootstrap(true).catch(() => { /* Keep defaults on startup failure. */ });
    return () => { bootstrapSequence.current += 1; };
  }, [loadBootstrap]);

  const refreshBootstrap = useCallback(() => loadBootstrap(false), [loadBootstrap]);

  const setToken = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      if (trimmed === tokenRef.current) return true;
      // Only prompt for an explicit user action. Server revocation and
      // session expiry use setTokenState directly and must never be vetoed.
      if (tokenRef.current && hasUnsavedDrafts() && !window.confirm(
        trimmed ? '切换身份将丢弃本页未保存的内容。仍要切换吗？' :
          '清除本机令牌将丢弃本页未保存的内容。令牌仍然有效。仍要退出吗？',
      )) return false;
      tokenRef.current = trimmed;
      setTokenState(trimmed);
      writeStoredToken(trimmed);
      healthEpochRef.current += 1;
      admin403InFlightRef.current = false;
      admin403CooldownUntilRef.current = 0;
      setHealthInvalidated(false);
      client.invalidate();
      setAuthEpoch((epoch) => epoch + 1);
      return true;
    },
    [client],
  );

  const [githubLogoutFailed, setGithubLogoutFailed] = useState(false);
  const signingOut = useRef(false);
  const signOutGithub = useCallback(async () => {
    if (signingOut.current) return;
    if (hasUnsavedDrafts() && !window.confirm(
      '退出 GitHub 登录将丢弃本页未保存的内容，清理当前会话关联的 Agent 并释放相应租约。仍要退出吗？',
    )) return;
    signingOut.current = true;
    setGithubLogoutFailed(false);
    try {
      await commands.logoutGithub(client);
    } catch {
      signingOut.current = false;
      setGithubLogoutFailed(true);
      return;
    }
    sessionInvalidationSeqRef.current += 1;
    healthEpochRef.current += 1;
    connectedRef.current = false;
    tokenRef.current = '';
    admin403InFlightRef.current = false;
    admin403CooldownUntilRef.current = 0;
    setHealthInvalidated(false);
    writeStoredToken('');
    setTokenState('');
    if (previousBootstrap.current.github_bound || previousBootstrap.current.github_username) {
      previousBootstrap.current = {
        ...previousBootstrap.current,
        github_bound: false,
        github_username: null,
      };
    }
    setBootstrap((prev) =>
      prev.github_bound || prev.github_username
        ? { ...prev, github_bound: false, github_username: null }
        : prev,
    );
    client.invalidate();
    location.assign(withBase('/'));
  }, [client]);

  const connected = Boolean(bootstrap.github_bound || token);
  connectedRef.current = connected;

  const healthQueryKey = `health:${connected ? 'auth' : 'anon'}:${authEpoch}`;
  /** Key of the latest settled health probe, used to hide a previous
   *  credential's health payload/error during the first render after a switch. */
  const healthResolvedKeyRef = useRef<string | null>(null);
  const confirmedMember = useRef<{ key: string; id: string | null; roleSig: string } | null>(null);
  const seededBootstrapIdentityRef = useRef<{ key: string; id: string | null; roleSig: string } | null>(null);
  const {
    data: health,
    loading: healthLoading,
    error: healthError,
    refresh: reloadHealth,
  } = useQuery<HostHealth>({
    key: healthQueryKey,
    enabled: connected,
    interval: POLL_INTERVAL_MS,
    fetcher: async (signal) => {
      const requestKey = healthQueryKey;
      const epoch = healthEpochRef.current;
      const wasAdmin403Reload = admin403InFlightRef.current;
      try {
        const resolved = await reads.health(client, signal, HEALTH_TIMEOUT_MS);
        if (!signal.aborted) healthResolvedKeyRef.current = requestKey;
        if (!signal.aborted && epoch === healthEpochRef.current) {
          // A different tab can change the session cookie without changing authEpoch.
          // Retire old requests before a late 401 can sign the new member out.
          const id = resolved.member_id ?? null;
          const roleSig = healthRoleSignature(resolved);
          if (confirmedMember.current?.key === requestKey) {
            if (confirmedMember.current.id !== id) {
              client.invalidate();
              // Inactive monitor tabs retain snapshots by credential epoch.
              // Rotate their keys as well when another tab switches accounts.
              setAuthEpoch((epoch) => epoch + 1);
            } else if (confirmedMember.current.roleSig !== roleSig) {
              // Role promotion/demotion on the same member must invalidate cached ETags
              // (e.g. /api/site-notices) before role-scoped queries re-fetch.
              client.invalidate();
            }
          } else if (
            seededBootstrapIdentityRef.current?.key === requestKey &&
            (seededBootstrapIdentityRef.current.id !== id ||
              seededBootstrapIdentityRef.current.roleSig !== roleSig)
          ) {
            client.invalidate();
          }
          confirmedMember.current = { key: requestKey, id, roleSig };
          seededBootstrapIdentityRef.current = null;
          admin403InFlightRef.current = false;
          setHealthInvalidated(false);
          if (!isHealthAdmin(resolved)) {
            admin403CooldownUntilRef.current = 0;
          } else if (wasAdmin403Reload) {
            admin403CooldownUntilRef.current = Date.now() + POLL_INTERVAL_MS;
          }
        }
        return resolved;
      } catch (error) {
        if (!signal.aborted && !isAbortError(error)) {
          healthResolvedKeyRef.current = requestKey;
        }
        if (!signal.aborted && !isAbortError(error) && epoch === healthEpochRef.current) {
          admin403InFlightRef.current = false;
        }
        throw error;
      }
    },
  });

  const refreshHealth = useCallback(() => {
    healthEpochRef.current += 1;
    admin403InFlightRef.current = false;
    admin403CooldownUntilRef.current = 0;
    client.invalidate();
    reloadHealth();
  }, [client, reloadHealth]);

  const handleUnauthorized = useCallback(
    (status: number, path: string) => {
      // /api/health surfaces its own error guidance and explicit clear-token
      // action; /api/web/bootstrap, /api/runtime, and /auth/github/session are
      // startup/fallback probes that may return 401 without invalidating a valid token.
      if (isSessionProbePath(path)) return;
      if (!connectedRef.current && !tokenRef.current && !previousBootstrap.current.github_username) return;

      if (status === 403) {
        if (isGithubAccountPath(path) && !tokenRef.current) {
          // Removed team membership (403) or legacy Host expired-session 403:
          // clear GitHub session badges (bound or unbound) in SiteHeader to match AccountPage's GithubSignInCard.
          sessionInvalidationSeqRef.current += 1;
          healthEpochRef.current += 1;
          connectedRef.current = false;
          admin403InFlightRef.current = false;
          admin403CooldownUntilRef.current = 0;
          setHealthInvalidated(false);
          client.invalidate();
          if (previousBootstrap.current.github_bound || previousBootstrap.current.github_username) {
            previousBootstrap.current = {
              ...previousBootstrap.current,
              github_bound: false,
              github_username: null,
            };
          }
          setBootstrap((prev) =>
            prev.github_bound || prev.github_username
              ? { ...prev, github_bound: false, github_username: null }
              : prev,
          );
          setAuthEpoch((epoch) => epoch + 1);
          return;
        }
        if (!isAdminPath(path)) return;
        // Admin 403 (e.g. role demotion) drops stale admin state and refreshes
        // /api/health without wiping the member's valid token or GitHub session.
        if (admin403InFlightRef.current || Date.now() < admin403CooldownUntilRef.current) return;
        admin403InFlightRef.current = true;
        healthEpochRef.current += 1;
        client.invalidate();
        setHealthInvalidated(true);
        reloadHealth();
        return;
      }

      if (status !== 401) return;

      sessionInvalidationSeqRef.current += 1;
      healthEpochRef.current += 1;
      connectedRef.current = false;
      tokenRef.current = '';
      admin403InFlightRef.current = false;
      admin403CooldownUntilRef.current = 0;
      setHealthInvalidated(false);
      writeStoredToken('');
      setTokenState('');
      client.invalidate();
      if (previousBootstrap.current.github_bound || previousBootstrap.current.github_username) {
        previousBootstrap.current = {
          ...previousBootstrap.current,
          github_bound: false,
          github_username: null,
        };
      }
      setBootstrap((prev) =>
        prev.github_bound || prev.github_username
          ? { ...prev, github_bound: false, github_username: null }
          : prev,
      );
      setAuthEpoch((epoch) => epoch + 1);
    },
    [client, reloadHealth],
  );
  unauthorizedHandlerRef.current = handleUnauthorized;

  const healthMatchesKey = healthResolvedKeyRef.current === healthQueryKey;
  const bootstrapHealth =
    connected &&
    bootstrap.github_bound === true &&
    !token &&
    authEpoch === 0 &&
    !healthMatchesKey &&
    bootstrap.health &&
    typeof bootstrap.health.role === 'string' &&
    Array.isArray(bootstrap.health.roles)
      ? bootstrap.health
      : null;
  if (bootstrapHealth) {
    seededBootstrapIdentityRef.current = {
      key: healthQueryKey,
      id: bootstrapHealth.member_id ?? null,
      roleSig: healthRoleSignature(bootstrapHealth),
    };
  }
  const boundHealth = connected ? (healthMatchesKey ? health : bootstrapHealth) : null;
  const boundHealthError = connected && healthMatchesKey ? healthError : null;
  const boundHealthLoading = connected
    ? healthMatchesKey
      ? healthLoading
      : bootstrapHealth === null
    : false;
  const healthAuthFailed =
    boundHealthError instanceof ApiError
    && (boundHealthError.status === 401 || boundHealthError.status === 403);
  // An auth-failed or invalidated health probe must never keep serving the
  // previous identity as if the session or admin role were still valid.
  const currentHealth = connected && !healthAuthFailed && !healthInvalidated ? boundHealth : null;
  const currentHealthLoading = boundHealthLoading;
  const currentHealthError = boundHealthError;
  const hostMaintenance = Boolean(bootstrap.maintenance) || isMaintenanceError(currentHealthError);
  const roles = useMemo(() => healthRoles(currentHealth), [currentHealth]);
  /* An authenticated caller's roles are unknown until /api/health resolves;
     role-gated reads must wait instead of treating [] as "not verifier-only". */
  const rolesReady = !connected || currentHealth !== null;

  const isAdmin = isHealthAdmin(currentHealth);
  const isPlanner = isAdmin || roles.includes('planner');
  const memberId = currentHealth?.member_id ?? null;
  const hostCredential = currentHealth?.member_id === null;
  const verifierOnly = connected && isVerifierOnlyRoles(roles);
  const isProver = roles.includes('prover');
  const canCreateTask =
    hasPlannerCapability(bootstrap) && (isAdmin || (isPlanner && currentHealth?.planner_can_create_tasks !== false));
  const healthFailed = Boolean(currentHealthError);
  // A monitor route can unmount while the probe is pending or cooling down.
  // Keep both deadlines with the session, separate from page polling.
  const liveProbe = useRef<{ epoch: number; nextAt: number } | null>(null);
  const recheckLiveCapabilities = useCallback(async (isCurrent: () => boolean) => {
    if (liveProbe.current?.epoch === authEpoch && Date.now() < liveProbe.current.nextAt) return;
    const attempt = { epoch: authEpoch, nextAt: Infinity };
    liveProbe.current = attempt;
    let result: unknown;
    let deadline = 0;
    try {
      result = await reads.bootstrap({
        get: (path, options) => client.get(path, { ...options, noCache: true, localAuthError: true }),
      });
    } catch (error) {
      if (error instanceof ApiError) deadline = error.retryAfterAt ?? 0;
      return;
    } finally {
      attempt.nextAt = Math.max(Date.now() + LIVE_RECHECK_MS, deadline);
    }
    // An older replica must not undo a successful page read or a newer bootstrap.
    if (!isCurrent()) return;
    if (!isBootstrapPayload(result) || result.maintenance) return;
    const flags = {
      live_task_pages: 'live_task_pages' in result ? result.live_task_pages : false,
      live_task_other_status: 'live_task_other_status' in result ? result.live_task_other_status : false,
    };
    if (typeof flags.live_task_pages !== 'boolean' || typeof flags.live_task_other_status !== 'boolean') return;
    setBootstrap((current) => current === bootstrap ? { ...current, ...flags } : current);
  }, [authEpoch, bootstrap, client]);
  const access = useMemo<SessionAccess>(() => ({
    bootstrap, bootstrapReady, connected, authEpoch, client, rolesReady,
    memberId, isAdmin, isPlanner, isProver, verifierOnly, hostCredential, canCreateTask, healthFailed,
    canOpenWorkbench: connected || Boolean(bootstrap.tokenless_workbench),
    refreshBootstrap, recheckLiveCapabilities,
  }), [
    bootstrap, bootstrapReady, connected, authEpoch, client, rolesReady,
    memberId, isAdmin, isPlanner, isProver, verifierOnly, hostCredential, canCreateTask, healthFailed,
    refreshBootstrap, recheckLiveCapabilities,
  ]);

  const value = useMemo<SessionValue>(() => {
    return {
      ...access,
      token,
      isAuthenticated: connected,
      health: currentHealth,
      healthLoading: currentHealthLoading,
      healthError: currentHealthError,
      hostMaintenance,
      refreshHealth,
      roles,
      isVerifier: roles.some((role) => VERIFIER_ROLES.includes(role)),
      setToken,
      signOutGithub,
      githubLogoutFailed,
      refreshBootstrap,
    };
  }, [
    access,
    token,
    connected,
    currentHealth,
    currentHealthLoading,
    currentHealthError,
    hostMaintenance,
    refreshHealth,
    roles,
    setToken,
    signOutGithub,
    githubLogoutFailed,
    refreshBootstrap,
  ]);

  return (
    <SessionContext.Provider value={value}>
      <SessionAccessContext.Provider value={access}>{children}</SessionAccessContext.Provider>
    </SessionContext.Provider>
  );
}
