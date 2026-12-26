import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../src/api/client';
import { TOKEN_LIFETIME_MS, tokenStorageKey } from '../src/api/config';
import { reads } from '../src/api/endpoints';
import { readStoredToken, resolveBootstrap, writeStoredToken } from '../src/core/session';
import { mockHost } from './helpers';

const client = () => new ApiClient(() => '', undefined, () => '');

beforeEach(() => {
  localStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('resolveBootstrap', () => {
  it('prefers an injected bootstrap without touching the network', async () => {
    const { fetchMock } = mockHost({});
    window.__PROOFMESH_CONFIG__ = { bootstrap: { github_enabled: true, installer_origin: 'https://h.example' } };
    await expect(resolveBootstrap(client())).resolves.toMatchObject({
      github_enabled: true,
      github_username: null,
      installer_origin: 'https://h.example',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses GET /api/web/bootstrap when the Host serves it', async () => {
    mockHost({ '/api/web/bootstrap': { body: { github_enabled: true, github_username: 'octocat', github_bound: true } } });
    await expect(resolveBootstrap(client())).resolves.toMatchObject({
      github_enabled: true,
      github_username: 'octocat',
      github_bound: true,
      installer_origin: null,
    });
  });

  it('preserves explicit installer channel and origin from bootstrap or runtime', async () => {
    mockHost({ '/api/web/bootstrap': { body: {
      github_enabled: true, installer_origin: 'https://stage-new.example', installer_channel: 'dev',
    } } });
    await expect(resolveBootstrap(client())).resolves.toMatchObject({
      installer_origin: 'https://stage-new.example', installer_channel: 'dev',
    });
    mockHost({
      '/api/web/bootstrap': { status: 404, body: {} },
      '/api/runtime': { body: {
        github_login: false, installer_origin: 'https://stage-new.example', installer_channel: 'dev',
      } },
    });
    await expect(resolveBootstrap(client())).resolves.toMatchObject({
      installer_origin: 'https://stage-new.example', installer_channel: 'dev',
    });
  });
  it('accepts a stable or null bootstrap installer channel and rejects malformed channels', async () => {
    for (const installer_channel of ['stable', null]) {
      mockHost({ '/api/web/bootstrap': { body: { github_enabled: false, installer_channel } } });
      await expect(resolveBootstrap(client())).resolves.toMatchObject({ installer_channel });
    }
    mockHost({
      '/api/web/bootstrap': { body: { github_enabled: true, installer_channel: 'unknown' } },
      '/api/runtime': { body: { github_login: false } },
    });
    await expect(resolveBootstrap(client())).resolves.not.toHaveProperty('installer_channel');
  });

  it('derives GitHub mode and the installer origin from /api/runtime for anonymous visitors', async () => {
    const { calls } = mockHost({
      '/api/web/bootstrap': { status: 401, body: { error: 'bearer token required' } },
      '/api/runtime': { body: { github_login: true, client_artifacts_hosted: true, version: '3.0.0' } },
      '/auth/github/session': { body: { login: null, bound: false } },
    });
    await expect(resolveBootstrap(client())).resolves.toEqual({
      github_enabled: true,
      github_device_pat: true,
      github_username: null,
      github_bound: false,
      installer_origin: location.origin,
      version: '3.0.0',
      remote_verifier: false,
      tokenless_workbench: false,
      metacognition: false,
    });
    expect(calls.map((call) => call.path)).toEqual(['/api/web/bootstrap', '/api/runtime', '/auth/github/session']);
  });

  it('propagates capabilities and project_api v4 when /api/runtime advertises projects', async () => {
    mockHost({
      '/api/web/bootstrap': { status: 404, body: {} },
      '/api/runtime': {
        body: {
          github_login: false,
          client_artifacts_hosted: false,
          version: '4.2.1',
          capabilities: ['projects', 'tasks'],
        },
      },
    });
    await expect(resolveBootstrap(client())).resolves.toMatchObject({
      github_enabled: false,
      version: '4.2.1',
      capabilities: ['projects', 'tasks'],
      project_api: 'v4',
    });
  });

  it('skips /auth/github/session when /api/runtime reports GitHub login disabled', async () => {
    const { calls } = mockHost({
      '/api/web/bootstrap': { status: 404, body: {} },
      '/api/runtime': { body: { github_login: false, client_artifacts_hosted: false } },
    });
    await expect(resolveBootstrap(client())).resolves.toMatchObject({ github_enabled: false, installer_origin: null });
    expect(calls.some((call) => call.path === '/auth/github/session')).toBe(false);
  });

  it('detects GitHub login from /auth/github/session on Hosts without /api/runtime', async () => {
    mockHost({
      '/api/web/bootstrap': { status: 404, body: {} },
      '/api/runtime': { status: 404, body: {} },
      '/auth/github/session': { body: { login: 'octocat', bound: true } },
    });
    await expect(resolveBootstrap(client())).resolves.toMatchObject({
      github_enabled: true,
      github_username: 'octocat',
      github_bound: true,
    });
  });

  it('ignores malformed bootstrap payloads and falls back to runtime probes', async () => {
    const { calls } = mockHost({
      '/api/web/bootstrap': { body: { ok: true, github_enabled: 'yes' } },
      '/api/runtime': { body: { github_login: true, client_artifacts_hosted: false, version: '3.3.0' } },
      '/auth/github/session': { body: { login: null, bound: false } },
    });
    await expect(resolveBootstrap(client())).resolves.toMatchObject({
      github_enabled: true,
      github_bound: false,
      version: '3.3.0',
    });
    expect(calls.map((call) => call.path)).toEqual([
      '/api/web/bootstrap',
      '/api/runtime',
      '/auth/github/session',
    ]);
  });

  it('omits Authorization on /auth/github/session even when a member token is present', async () => {
    const authHeaders = new Map<string, string | null>();
    mockHost({
      '/api/web/bootstrap': (init) => {
        authHeaders.set('/api/web/bootstrap', new Headers(init?.headers).get('Authorization'));
        return { status: 401, body: { error: 'bootstrap disabled' } };
      },
      '/api/runtime': (init) => {
        authHeaders.set('/api/runtime', new Headers(init?.headers).get('Authorization'));
        return { body: { github_login: true, client_artifacts_hosted: false } };
      },
      '/auth/github/session': (init) => {
        authHeaders.set('/auth/github/session', new Headers(init?.headers).get('Authorization'));
        return { body: { login: null, bound: false } };
      },
    });
    const authedClient = new ApiClient(() => 'pm-stale-token', undefined, () => '');
    await resolveBootstrap(authedClient);
    expect(authHeaders.get('/api/web/bootstrap')).toBe('Bearer pm-stale-token');
    expect(authHeaders.get('/auth/github/session')).toBeNull();

    authHeaders.clear();
    await reads.githubSession(authedClient);
    expect(authHeaders.get('/auth/github/session')).toBeNull();
  });
});

describe('stored member token', () => {
  it('round-trips within the lifetime and expires afterwards', () => {
    vi.useFakeTimers();
    writeStoredToken('pm-test');
    expect(readStoredToken()).toBe('pm-test');
    vi.advanceTimersByTime(TOKEN_LIFETIME_MS + 1);
    expect(readStoredToken()).toBe('');
    expect(localStorage.getItem(tokenStorageKey())).toBeNull();
  });

  it('rejects records whose expiry lies beyond the lifetime', () => {
    localStorage.setItem(
      tokenStorageKey(),
      JSON.stringify({ token: 'forged', expiresAt: Date.now() + TOKEN_LIFETIME_MS * 10 }),
    );
    expect(readStoredToken()).toBe('');
  });
});
