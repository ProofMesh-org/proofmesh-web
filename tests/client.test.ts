import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, errorMessage } from '../src/api/client';

function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => headers[name] ?? null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('ApiClient', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the bearer token and parses JSON', async () => {
    const fetchMock = vi.fn(async () => respond(200, { ok: true }, { ETag: 'W/"abc"' }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 'secret', undefined, () => '');
    await expect(api.get('/api/health')).resolves.toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret');
    expect(init.redirect).toBe('error');
  });

  it('reuses the cached body on 304 and sends If-None-Match', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respond(200, { tasks: [] }, { ETag: 'W/"v1"' }))
      .mockResolvedValueOnce(respond(304, {}));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => '', undefined, () => '');
    await api.get('/api/tasks');
    await expect(api.get('/api/tasks')).resolves.toEqual({ tasks: [] });
    const [, secondInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect((secondInit.headers as Record<string, string>)['If-None-Match']).toBe('W/"v1"');
  });

  it('maps error bodies onto ApiError with status and reload flag', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(503, { error: 'reload pending', reload_status: 'pending' })),
    );
    const api = new ApiClient(() => '', undefined, () => '');
    const failure = (await api.get('/api/cluster/live').catch((error) => error)) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(503);
    expect(failure.reloadStatus).toBe('pending');
    expect(failure.unavailable).toBe(true);
    expect(failure.message).toBe('reload pending');
  });

  it('drops cached reads after a 401', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respond(200, { ok: true }, { ETag: 'W/"v1"' }))
      .mockResolvedValueOnce(respond(401, { error: 'missing bearer' }))
      .mockResolvedValueOnce(respond(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const onUnauthorized = vi.fn();
    const api = new ApiClient(() => '', onUnauthorized, () => '');
    await api.get('/api/health');
    await api.get('/api/health').catch(() => undefined);
    await api.get('/api/health');
    const [, thirdInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit];
    expect((thirdInit.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
    expect(onUnauthorized).toHaveBeenCalledWith(401, '/api/health');
  });

  it('posts JSON without a timeout (verification can take minutes)', async () => {
    const fetchMock = vi.fn(async () => respond(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 't', undefined, () => '');
    await api.post('/api/tasks/x/policy', { priority: 5 });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.signal).toBeUndefined();
    expect(init.body).toBe('{"priority":5}');
  });

  it('reports the engine timeouts as a friendly message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('aborted', 'AbortError');
      }),
    );
    const api = new ApiClient(() => '', undefined, () => '');
    await expect(api.get('/api/health')).rejects.toThrow('请求超时，请检查网络或 Host 状态');
  });

  it('omits the Authorization header when omitAuth is set on GET or POST', async () => {
    const fetchMock = vi.fn(async () => respond(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 'secret', undefined, () => '');
    await api.get('/auth/github/session', { omitAuth: true });
    await api.post('/auth/github/session', { probe: true }, { omitAuth: true });
    await api.get('/api/health');
    const [, getOmitInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const [, postOmitInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    const [, getAuthInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit];
    expect((getOmitInit.headers as Record<string, string>).Authorization).toBeUndefined();
    expect((postOmitInit.headers as Record<string, string>).Authorization).toBeUndefined();
    expect((getAuthInit.headers as Record<string, string>).Authorization).toBe('Bearer secret');
  });

  it('ignores a 401 from a GET started before the session was invalidated', async () => {
    let resolveFetch!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(() => pending));
    const onUnauthorized = vi.fn();
    const api = new ApiClient(() => 'token-a', onUnauthorized, () => '');
    const request = api.get('/api/health');
    api.invalidate();
    resolveFetch(respond(401, { error: 'old session expired' }));
    await expect(request).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('ignores a 401 when invalidation happens while the response body is being read', async () => {
    let resolveText!: (value: string) => void;
    const pendingText = new Promise<string>((resolve) => {
      resolveText = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 401,
        ok: false,
        headers: { get: () => null },
        text: () => pendingText,
      }) as unknown as Response),
    );
    const onUnauthorized = vi.fn();
    const api = new ApiClient(() => 'token-a', onUnauthorized, () => '');
    const request = api.get('/api/protected');
    await Promise.resolve();
    api.invalidate();
    resolveText(JSON.stringify({ error: 'old session expired' }));
    await expect(request).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('does not write a stale 200 response or a noCache read into the current ETag cache', async () => {
    let resolveFetch!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(respond(200, { fresh: true }, { ETag: 'W/"no-cache"' }))
      .mockResolvedValueOnce(respond(200, { latest: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 'token-a', undefined, () => '');
    const stale = api.get('/api/tasks');
    api.invalidate();
    resolveFetch(respond(200, { stale: true }, { ETag: 'W/"stale"' }));
    await expect(stale).resolves.toEqual({ stale: true });
    await expect(api.get('/api/tasks', { noCache: true })).resolves.toEqual({ fresh: true });
    await expect(api.get('/api/tasks')).resolves.toEqual({ latest: true });
    const [, secondInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    const [, thirdInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit];
    expect((secondInit.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
    expect((thirdInit.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
  });

  it('ignores a stale 401 response from a POST started before invalidation', async () => {
    let resolveFetch!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(() => pending));
    const onUnauthorized = vi.fn();
    const api = new ApiClient(() => 'token-a', onUnauthorized, () => '');
    const request = api.post('/api/admin/reload', {});
    api.invalidate();
    resolveFetch(respond(401, { error: 'old session expired' }));
    await expect(request).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});

describe('error helpers', () => {
  it('never returns undefined messages', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('text')).toBe('text');
    expect(errorMessage(undefined)).toBe('操作失败，请重试');
  });
});
