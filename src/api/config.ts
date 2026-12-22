/* Runtime configuration.
 *
 * A static client learns deployment facts at runtime. Precedence:
 *   1. window.__PROOFMESH_CONFIG__ (injected by a reverse proxy via /bootstrap.js)
 *   2. GET /api/web/bootstrap
 *   3. endpoint probes (/api/runtime, /auth/github/session, public snapshot)
 */

import type { BootstrapResponse } from './types';

export interface InjectedConfig {
  /** Explicit compatibility mode for installations still serving the #725 catalogue. */
  project_api?: 'v4' | 'legacy';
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

export function projectApi(bootstrap: BootstrapResponse) {
  const override = injectedConfig().project_api;
  if (override) return override;
  if (bootstrap.capabilities && !bootstrap.capabilities.includes('projects')) return 'disabled';
  return bootstrap.project_api ?? 'v4';
}

// After migration 0026, cluster-live still returns an empty verifier pool.
// Older deployments without a route manifest retain their original UI.
export function hasVerifierPool(bootstrap: BootstrapResponse): boolean {
  return bootstrap.capabilities?.includes('verifiers') ?? true;
}

/** Result patrol routes are retired on v4 native Hosts without `patrol` capability. */
export function hasPatrol(bootstrap: BootstrapResponse): boolean {
  return bootstrap.capabilities?.includes('patrol') ?? true;
}

/** Verified-lemma toolkit search is retired on v4 native Hosts without `toolkit` capability. */
export function hasToolkit(bootstrap: BootstrapResponse): boolean {
  return bootstrap.capabilities?.includes('toolkit') ?? true;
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
