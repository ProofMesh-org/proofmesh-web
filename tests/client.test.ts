import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, errorMessage } from '../src/api/client';
import { reads } from '../src/api/endpoints';

function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => headers[name] ?? null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('ApiClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends the bearer token and parses JSON', async () => {
    const fetchMock = vi.fn(async () => respond(200, { ok: true }, { ETag: 'W/"abc"' }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 'secret', undefined, () => '');
    await expect(api.get('/api/health')).resolves.toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret');
    expect(init.redirect).toBe('error');
  });

  it('bounds validated pages separately and promotes a cached page on 304', async () => {
    const tags: Array<string | undefined> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const tag = (init.headers as Record<string, string>)['If-None-Match'];
      tags.push(tag);
      return tag ? respond(304, {}) : respond(200, { url }, { ETag: '"ok"' });
    });
    const api = new ApiClient(() => '', undefined, () => '');
    const page = (n: number) => api.get<{ url: string }>(`/page/${n}`, {
      validatePage: row => expect(row.url).toBe(`/page/${n}`),
    });
    await api.get('/unrelated');
    for (let n = 1; n <= 8; n++) await page(n);
    await page(1);
    await page(9);
    await page(1);
    await page(2);
    await api.get('/unrelated');
    expect(tags.slice(-5)).toEqual(['"ok"', undefined, '"ok"', undefined, '"ok"']);
    api.invalidate();
    await page(1);
    expect(tags.at(-1)).toBeUndefined();
  });

  it('does not cache a response rejected by the page validator', async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond(200, {}, { ETag: '"wrong"' }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => '', undefined, () => '');
    const validatePage = () => { throw new Error('wrong page'); };
    for (let i = 0; i < 2; i++) await expect(api.get('/page', { validatePage })).rejects.toThrow('wrong page');
    expect(fetchMock.mock.calls[1][1].headers['If-None-Match']).toBeUndefined();
  });

  it('runs each page validator even alongside a plain GET or on a cached 304', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond(200, {}, { ETag: '"plain"' }))
      .mockResolvedValueOnce(respond(200, { page: 1 }, { ETag: '"page"' }))
      .mockResolvedValueOnce(respond(200, { page: 1 }, { ETag: '"bad"' }))
      .mockResolvedValueOnce(respond(304, {}))
      .mockResolvedValueOnce(respond(200, { page: 2 }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => '', undefined, () => '');
    const reject = () => { throw new Error('wrong page'); };
    const plain = api.get('/same');
    const valid = api.get('/same', { validatePage: row => expect(row).toEqual({ page: 1 }) });
    const invalid = api.get('/same', { validatePage: reject });
    await expect(plain).resolves.toEqual({});
    await expect(valid).resolves.toEqual({ page: 1 });
    await expect(invalid).rejects.toThrow('wrong page');
    await expect(api.get('/same', { validatePage: reject })).rejects.toThrow('wrong page');
    expect(fetchMock.mock.calls[3][1].headers['If-None-Match']).toBe('"page"');
    await api.get('/same', { validatePage: row => expect(row).toEqual({ page: 2 }) });
    expect(fetchMock.mock.calls[4][1].headers['If-None-Match']).toBeUndefined();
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

  it('keeps full task proofs and summaries in separate ETag cache entries', async () => {
    const full = { task_id: 'L-1', merged_source: 'example : True := trivial' };
    const summary = { task_id: 'L-1' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond(200, full, { ETag: 'W/"full"' }))
      .mockResolvedValueOnce(respond(200, summary, { ETag: 'W/"summary"' }))
      .mockResolvedValueOnce(respond(304, {}));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => '', undefined, () => '');

    await reads.task(api, 'L-1');
    await expect(reads.taskSummary(api, 'L-1')).resolves.toEqual(summary);
    await expect(reads.task(api, 'L-1')).resolves.toEqual(full);

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.headers['If-None-Match']])).toEqual([
      ['/api/tasks/L-1?include_proofs=1', undefined],
      ['/api/tasks/L-1?include_proofs=0', undefined],
      ['/api/tasks/L-1?include_proofs=1', 'W/"full"'],
    ]);
  });

  it('clears old model reads without invalidating a concurrent write', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond(200, {}, { ETag: 'W/"old"' }))
      .mockResolvedValueOnce(respond(200, { saved: true }))
      .mockResolvedValueOnce(respond(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => '', undefined, () => '');
    await api.get('/api/models/tiers');
    const write = api.post('/api/tasks', {});
    api.clearReadCache();
    await expect(write).resolves.toEqual({ saved: true });
    await api.get('/api/models/tiers');
    expect(fetchMock.mock.calls[2][1].headers['If-None-Match']).toBeUndefined();
  });

  it('rejects a 2xx non-JSON response instead of treating HTML as data', async () => {
    const html = '<!doctype html><html><body>SPA fallback</body></html>';
    const fetchMock = vi.fn(async () =>
      ({
        status: 200,
        ok: true,
        headers: { get: (name: string) => (name === 'ETag' ? 'W/"html"' : null) },
        text: async () => html,
      }) as unknown as Response,
    );
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => '', undefined, () => '');
    const failure = (await api.get('/api/tasks').catch((error) => error)) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(200);
    expect(failure.path).toBe('/api/tasks');
    expect(failure.message).not.toContain('SPA fallback');

    await api.get('/api/tasks').catch(() => undefined);
    const [, secondGetInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect((secondGetInit.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
    await expect(api.post('/api/tasks', {})).rejects.toBeInstanceOf(ApiError);
  });

  it('maps a non-JSON error response to the HTTP status without echoing the body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ({
          status: 502,
          ok: false,
          headers: { get: () => null },
          text: async () => '<html><body>Bad Gateway secret-proxy</body></html>',
        }) as unknown as Response,
      ),
    );
    const api = new ApiClient(() => '', undefined, () => '');
    const failure = (await api.get('/api/health').catch((error) => error)) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(502);
    expect(failure.message).toBe('HTTP 502');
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

  it('sends PUT JSON with Authorization header for v4 workbench bindings', async () => {
    const fetchMock = vi.fn(async () => respond(200, { revision: 1, enabled: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 'pmt_test', undefined, () => '');
    const res = await api.put<{ revision: number }>('/api/v4/projects/p/benches/parity-725', {
      expected_revision: 0,
      enabled: true,
    });
    expect(res.revision).toBe(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v4/projects/p/benches/parity-725');
    expect(init.method).toBe('PUT');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer pmt_test');
    expect(init.body).toBe('{"expected_revision":0,"enabled":true}');
  });

  it('reports real timer timeouts as a friendly message while rethrowing non-timeout AbortErrors (C-069)', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      ),
    );
    const api = new ApiClient(() => '', undefined, () => '');
    const timedReq = api.get('/api/health', { timeoutMs: 250 });
    vi.advanceTimersByTime(250);
    await expect(timedReq).rejects.toThrow('请求超时，请检查网络或 Host 状态');

    // Non-timeout AbortError (e.g. caller cancel / unmount) must NOT be rewritten as timeout
    const caller = new AbortController();
    const cancelledReq = api.get('/api/health', { signal: caller.signal, timeoutMs: 5_000 });
    caller.abort();
    const err = await cancelledReq.catch((e) => e);
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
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

  it('aborts a 401 from a GET started before the session was invalidated', async () => {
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
    const err = await request.catch((e) => e);
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('aborts a 401 when invalidation happens while the response body is being read', async () => {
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
    const err = await request.catch((e) => e);
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('aborts stale 200 and stale 304 GET responses after session invalidation without polluting ETag cache', async () => {
    let resolveStale200!: (value: Response) => void;
    const pending200 = new Promise<Response>((resolve) => {
      resolveStale200 = resolve;
    });
    let resolveStale304!: (value: Response) => void;
    const pending304 = new Promise<Response>((resolve) => {
      resolveStale304 = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respond(200, { cached: 'old-user' }, { ETag: 'W/"old"' }))
      .mockReturnValueOnce(pending304)
      .mockReturnValueOnce(pending200)
      .mockResolvedValueOnce(respond(200, { fresh: true }, { ETag: 'W/"no-cache"' }))
      .mockResolvedValueOnce(respond(200, { latest: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 'token-a', undefined, () => '');

    // Seed cache, start a conditional GET that resolves 304 after invalidation -> must abort, never leak old-user cache
    await expect(api.get('/api/tasks')).resolves.toEqual({ cached: 'old-user' });
    const stale304 = api.get('/api/tasks');
    api.invalidate();
    resolveStale304(respond(304, {}));
    const err304 = await stale304.catch((e) => e);
    expect(err304).toBeInstanceOf(DOMException);
    expect((err304 as DOMException).name).toBe('AbortError');

    // Start another GET that resolves 200 after invalidation -> must abort and never populate cache
    const stale200 = api.get('/api/tasks');
    api.invalidate();
    resolveStale200(respond(200, { stale: true }, { ETag: 'W/"stale"' }));
    const err200 = await stale200.catch((e) => e);
    expect(err200).toBeInstanceOf(DOMException);
    expect((err200 as DOMException).name).toBe('AbortError');

    await expect(api.get('/api/tasks', { noCache: true })).resolves.toEqual({ fresh: true });
    await expect(api.get('/api/tasks')).resolves.toEqual({ latest: true });
    const [, noCacheInit] = fetchMock.mock.calls[3] as unknown as [string, RequestInit];
    const [, latestInit] = fetchMock.mock.calls[4] as unknown as [string, RequestInit];
    expect((noCacheInit.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
    expect((latestInit.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
  });

  it('aborts a stale 401 response from a POST started before invalidation', async () => {
    let resolveFetch!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(() => pending));
    const onUnauthorized = vi.fn();
    const api = new ApiClient(() => 'token-a', onUnauthorized, () => '');
    const request = api.post('/api/admin/maintenance', { enabled: false });
    api.invalidate();
    resolveFetch(respond(401, { error: 'old session expired' }));
    const err = await request.catch((e) => e);
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});

describe('error helpers', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('never returns undefined messages', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('text')).toBe('text');
    expect(errorMessage(undefined)).toBe('操作失败，请重试');
  });

  it('parses Retry-After header (seconds and HTTP-date) and JSON body fallback on HTTP 429 (#291)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T00:10:00Z'));

    const httpDate = new Date('2026-12-30T00:10:25Z').toUTCString();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respond(429, { error: 'query rate limit exceeded' }, { 'Retry-After': '12' }))
      .mockResolvedValueOnce(respond(429, { error: 'rate limited' }, { 'Retry-After': httpDate }))
      .mockResolvedValueOnce(respond(429, { error: 'query rate limit exceeded', retry_after_seconds: 8 }));
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => 'tok', undefined, () => '');

    const fromSeconds = (await api.get('/api/tasks').catch((e) => e)) as ApiError;
    expect(fromSeconds).toBeInstanceOf(ApiError);
    expect(fromSeconds.rateLimited).toBe(true);
    expect(fromSeconds.retryAfterSeconds).toBe(12);
    expect(fromSeconds.retryAfterAt).toBe(Date.now() + 12_000);
    expect(errorMessage(fromSeconds)).toContain('12 秒后');

    const fromDate = (await api.post('/mcp', {}).catch((e) => e)) as ApiError;
    expect(fromDate.rateLimited).toBe(true);
    expect(fromDate.retryAfterSeconds).toBe(25);
    expect(errorMessage(fromDate)).toContain('25 秒后');

    const fromBody = (await api.get('/api/tasks').catch((e) => e)) as ApiError;
    expect(fromBody.retryAfterSeconds).toBe(8);
    expect(errorMessage(fromBody)).toContain('8 秒后');

    vi.advanceTimersByTime(9_000);
    expect(errorMessage(fromBody)).toContain('现在可以重试');
  });
});
