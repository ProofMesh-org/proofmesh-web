/* Runtime configuration.
 *
 * A static client learns deployment facts at runtime. Precedence:
 *   1. window.__PROOFMESH_CONFIG__ (injected by a reverse proxy via /bootstrap.js)
 *   2. GET /api/web/bootstrap
 *   3. endpoint probes (/api/runtime, /auth/github/session, public snapshot)
 */

import type { BootstrapResponse } from './types';

export interface InjectedConfig {
  /** Explicit project API mode override. */
  project_api?: 'v4';
  /** Absolute Host base, e.g. "https://host.example/team". Defaults to same origin. */
  api_base?: string;
  /** Pre-resolved bootstrap payload (skips network probing). */
  bootstrap?: Partial<BootstrapResponse>;
}

declare global {
  interface Window {
    __PROOFMESH_CONFIG__?: InjectedConfig;
  }
}

export function injectedConfig(): InjectedConfig {
  return (typeof window !== 'undefined' && window.__PROOFMESH_CONFIG__) || {};
}

export function projectApi(bootstrap: BootstrapResponse): 'v4' | 'disabled' {
  const override = injectedConfig().project_api;
  if (override === 'v4') return 'v4';
  if (bootstrap.capabilities && !bootstrap.capabilities.includes('projects')) return 'disabled';
  return 'v4';
}

function hasCapability(bootstrap: BootstrapResponse, capability: string): boolean {
  return bootstrap.capabilities ? bootstrap.capabilities.includes(capability) : true;
}

// After migration 0026, cluster-live still returns an empty verifier pool.
// Older deployments without a route manifest retain their original UI.
export function hasVerifierPool(bootstrap: BootstrapResponse): boolean {
  return bootstrap.capabilities?.includes('verifiers') ?? true;
}

/** Member lease usage and Agent activity (/api/me/agents). Defaults to true on legacy Hosts without a manifest. */
export function hasAgentsCapability(bootstrap: BootstrapResponse): boolean {
  return hasCapability(bootstrap, 'agents');
}

/** Personal Access Token routes (/api/me/tokens) mount when agents or GitHub WebFlow is enabled.
 *  Defaults to true on legacy Hosts without a capabilities manifest. */
export function hasPersonalTokensCapability(bootstrap: BootstrapResponse): boolean {
  if (!bootstrap.capabilities) return true;
  return hasAgentsCapability(bootstrap) || Boolean(bootstrap.github_enabled);
}

/** Host admin control plane (/api/admin). Defaults to true on legacy Hosts without a manifest. */
export function hasAdminControlCapability(bootstrap: BootstrapResponse): boolean {
  return hasCapability(bootstrap, 'admin-control');
}

/** Planner REST routes (task create, credits, proposals, policy, node guidance/routing/release/counterexample). */
export function hasPlannerCapability(bootstrap: BootstrapResponse): boolean {
  return hasCapability(bootstrap, 'planner');
}

/** The older planner capability only advertises task routes. Never probe the new routes blindly. */
export function hasPlannerFlow(bootstrap: BootstrapResponse): boolean {
  return bootstrap.planner_flow === true ||
    (bootstrap.planner_flow === undefined && bootstrap.capabilities?.includes('planner_flow') === true);
}

export function hasPlannerFlowAdmin(bootstrap: BootstrapResponse): boolean {
  return bootstrap.capabilities?.includes('planner_flow_admin') === true;
}

/** Detailed member points history (`/api/me/points`). Opt-in by Host capability. */
export function hasMemberPointsCapability(bootstrap: BootstrapResponse): boolean {
  return bootstrap.capabilities?.includes('member_points') === true;
}

/** Server-hosted contributor profile read/write routes (`/api/me/profile`, `/api/profiles/{id}`).
 *  Strictly opt-in so older Hosts never receive speculative 404 probes. */
export function hasProfilesCapability(bootstrap: BootstrapResponse): boolean {
  return bootstrap.capabilities?.includes('profiles') === true;
}

/** MCP HTTP JSON-RPC channel (POST /mcp and verification jobs). */
export function hasMcpCapability(bootstrap: BootstrapResponse): boolean {
  return hasCapability(bootstrap, 'mcp');
}

/** Goldbach admin/sync surfaces are only enabled when the Host advertises a
 *  dedicated Goldbach capability token (T04 C-006/C-066) or live GOLDBACH_OPS
 *  (`sync-health`/`reflux-congestion`/`task-breaker`) alongside `admin-control`
 *  — never generic `planner` or `admin-control` alone (X02 SEAM-04). */
export function hasGoldbachAdmin(bootstrap: BootstrapResponse): boolean {
  const caps = bootstrap.capabilities;
  if (!caps) return false;
  if (caps.includes('goldbach') || caps.includes('goldbach-admin')) return true;
  const hasGoldbachOps =
    caps.includes('sync-health')
    || caps.includes('reflux-congestion')
    || caps.includes('task-breaker');
  return hasGoldbachOps && caps.includes('admin-control');
}

/** Base for REST calls. Empty string means "same origin". */
export function apiBase(): string {
  return (injectedConfig().api_base || import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
}

/** Stable localStorage key for the member token, scoped per Host. */
export function tokenStorageKey(): string {
  const scope = apiBase() || (typeof location !== 'undefined' ? location.origin : 'proofmesh');
  return `proofmesh_token_${encodeURIComponent(scope)}`;
}

export const TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export const POLL_INTERVAL_MS = 15_000;
export const GET_TIMEOUT_MS = 15_000;
