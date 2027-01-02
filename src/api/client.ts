/* Transport layer for the web front end.
 *
 * Contract (identical semantics to the Engine's inline `api()` helper):
 *  - GET reads are cacheable via weak ETag; a 304 reuses the cached body.
 *  - GET reads have a 15s deadline (polling must not hang the view).
 *  - POST mutations have no deadline: an aborted write could be retried and
 *    applied twice.
 *  - 401/403 invalidate the cache so the next poll re-authenticates.
 *  - Non-2xx bodies are `{"error": string}` plus optional `reload_status`.
 */

import { GET_TIMEOUT_MS, apiBase } from './config';

export interface ApiErrorOptions {
  status: number;
  path: string;
  reloadStatus?: string;
  retryAfterSeconds?: number;
  retryAfterAt?: number;
  body?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly path: string;
  readonly reloadStatus?: string;
  readonly retryAfterSeconds?: number;
  readonly retryAfterAt?: number;
  readonly body?: unknown;

  constructor(message: string, options: ApiErrorOptions) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status;
    this.path = options.path;
    this.reloadStatus = options.reloadStatus;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.retryAfterAt = options.retryAfterAt;
    this.body = options.body;
  }

  get unauthorized(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /** Host or proxy rejected the request due to rate limiting (HTTP 429). */
  get rateLimited(): boolean {
    return this.status === 429;
  }

  /** Host is reloading deployment configuration or under maintenance. */
  get unavailable(): boolean {
    return this.status === 503;
  }
}

export interface RequestOptions {
  /** Keep an optional read's 401/403 local while still dropping its cached response. */
  localAuthError?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Skip the ETag cache entry for this read. */
  noCache?: boolean;
  /** Disable in-flight GET coalescing for this read (defaults to true for cacheable reads). */
  dedupe?: boolean;
  /** Skip attaching the Authorization Bearer header (e.g. cookie-only session probes). */
  omitAuth?: boolean;
}

type CacheEntry = { etag: string; value: unknown };
const MAX_CACHED_PAGES = 8;

type ReadOptions<T> = RequestOptions & {
  /** Validate before admitting a page to the separate bounded ETag cache. */
  validatePage?: (page: T) => void;
};

type InflightEntry = {
  promise: Promise<unknown>;
  controller: AbortController;
  waiters: number;
  abortAll: () => void;
};

function staleSessionAbort(): DOMException {
  return new DOMException('Session invalidated', 'AbortError');
}

function callerAbortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

export class ApiClient {
  private cache = new Map<string, CacheEntry>();
  private pages = new Map<string, CacheEntry>();
  private inflight = new Map<string, InflightEntry>();
  /** Session generation: responses from an older credential session are stale. */
  private generation = 0;

  constructor(
    private readonly readToken: () => string,
    private readonly onUnauthorized?: (status: number, path: string) => void,
    private readonly base: () => string = apiBase,
  ) {}

  /** Drop every cached read and retire in-flight responses on credential change. */
  invalidate(): void {
    this.generation += 1;
    this.clearReadCache();
  }

  /** Detach old ETags without retiring unrelated in-flight writes. */
  clearReadCache(): void {
    this.cache = new Map();
    this.pages = new Map();
    this.inflight = new Map();
  }

  async get<T>(path: string, options: ReadOptions<T> = {}): Promise<T> {
    const {
      signal,
      timeoutMs = GET_TIMEOUT_MS,
      noCache,
      dedupe = true,
      omitAuth,
      localAuthError,
    } = options;
    const requestGeneration = this.generation;
    const token = omitAuth ? '' : this.readToken();
    const cache = options.validatePage ? this.pages : this.cache;
    const inflight = this.inflight;
    // Page validators are per caller. A shared GET would only run the first validator.
    const dedupeKey =
      dedupe && !options.validatePage && !noCache && !omitAuth && !localAuthError && !signal?.aborted
        ? `${requestGeneration}:${token}:${timeoutMs}:${path}`
        : null;

    if (dedupeKey) {
      const existing = inflight.get(dedupeKey);
      if (existing) {
        return this.joinInflight<T>(existing, signal, requestGeneration);
      }
    }

    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    // In-flight reads retain the old map when the UI changes identity.
    const cached = noCache ? undefined : cache.get(path);
    if (cached) headers['If-None-Match'] = cached.etag;

    let timedOut = false;
    let abortedByWaiters = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const run = (async (): Promise<unknown> => {
      try {
        const response = await fetch(this.base() + path, {
          headers,
          method: 'GET',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        });
        if (requestGeneration !== this.generation) throw staleSessionAbort();
        if (response.status === 304 && cached) {
          if (options.validatePage) {
            const current = cache.get(path) === cached;
            if (current) cache.delete(path);
            options.validatePage(cached.value as T);
            if (current) cache.set(path, cached);
          }
          return cached.value as T;
        }
        const parsed = await readJson(response);
        if (requestGeneration !== this.generation) throw staleSessionAbort();
        if (response.status === 401 || response.status === 403) {
          cache.delete(path);
          if (!localAuthError) this.onUnauthorized?.(response.status, path);
        }
        if (!response.ok) {
          if (options.validatePage && response.status === 404) cache.delete(path);
          throw toError(response.status, path, parsed.ok ? parsed.value : {}, response.headers);
        }
        // Discard the old validator on replacement, including malformed pages.
        if (options.validatePage && cached && cache.get(path) === cached) cache.delete(path);
        if (!parsed.ok) {
          throw new ApiError(NON_JSON_MESSAGE, { status: response.status, path });
        }
        const body = parsed.value;
        options.validatePage?.(body as T);
        if (!noCache && response.status === 200) {
          const etag = response.headers.get('ETag');
          if (etag) cache.set(path, { etag, value: body });
          else cache.delete(path);
          if (options.validatePage && cache.size > MAX_CACHED_PAGES) {
            const oldest = cache.keys().next();
            if (!oldest.done) cache.delete(oldest.value);
          }
        }
        return body;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          const callerAborted = dedupeKey ? abortedByWaiters : Boolean(signal?.aborted);
          if (timedOut && !callerAborted && requestGeneration === this.generation) {
            throw new ApiError('请求超时，请检查网络或 Host 状态', { status: 0, path });
          }
          throw error;
        }
        throw error;
      } finally {
        clearTimeout(timer);
        if (dedupeKey && inflight.get(dedupeKey)?.controller === controller) {
          inflight.delete(dedupeKey);
        }
      }
    })();

    if (dedupeKey) {
      // Prevent unhandled rejection if every waiter aborts before `run` settles.
      run.catch(() => {});
      const entry: InflightEntry = {
        promise: run,
        controller,
        waiters: 0,
        abortAll: () => {
          abortedByWaiters = true;
          if (inflight.get(dedupeKey)?.controller === controller) {
            inflight.delete(dedupeKey);
          }
          controller.abort();
        },
      };
      inflight.set(dedupeKey, entry);
      return this.joinInflight<T>(entry, signal, requestGeneration);
    }

    const abort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    try {
      return (await run) as T;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  private joinInflight<T>(
    entry: InflightEntry,
    signal: AbortSignal | undefined,
    requestGeneration: number,
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(callerAbortError());
    }
    entry.waiters += 1;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        entry.waiters = Math.max(0, entry.waiters - 1);
      };
      const onAbort = () => {
        if (settled) return;
        const isLastWaiter = entry.waiters <= 1;
        cleanup();
        if (isLastWaiter) {
          entry.abortAll();
        }
        reject(callerAbortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (value) => {
          if (settled) return;
          cleanup();
          if (signal?.aborted) reject(callerAbortError());
          else if (requestGeneration !== this.generation) reject(staleSessionAbort());
          else resolve(value as T);
        },
        (error) => {
          if (settled) return;
          cleanup();
          if (signal?.aborted) reject(callerAbortError());
          else reject(error);
        },
      );
    });
  }

  async post<T>(path: string, data: unknown = {}, options: RequestOptions = {}): Promise<T> {
    return this.send<T>('POST', path, data, options);
  }

  async put<T>(path: string, data: unknown = {}, options: RequestOptions = {}): Promise<T> {
    return this.send<T>('PUT', path, data, options);
  }

  async delete<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.send<T>('DELETE', path, undefined, options);
  }

  private async send<T>(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    data: unknown = {},
    options: RequestOptions = {},
  ): Promise<T> {
    const headers: Record<string, string> = method === 'DELETE' ? {} : { 'Content-Type': 'application/json' };
    const requestGeneration = this.generation;
    const cache = this.cache;
    const token = options.omitAuth ? '' : this.readToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(this.base() + path, {
      method,
      headers,
      body: method === 'DELETE' ? undefined : JSON.stringify(data ?? {}),
      redirect: 'error',
      signal: options.signal,
    });
    if (requestGeneration !== this.generation) throw staleSessionAbort();
    const parsed = await readJson(response);
    if (requestGeneration !== this.generation) throw staleSessionAbort();
    if (response.status === 401 || response.status === 403) {
      cache.delete(path);
      this.onUnauthorized?.(response.status, path);
    }
    if (!response.ok) {
      throw toError(response.status, path, parsed.ok ? parsed.value : {}, response.headers);
    }
    if (!parsed.ok) {
      throw new ApiError(NON_JSON_MESSAGE, { status: response.status, path });
    }
    return (response.status === 204 ? undefined : parsed.value) as T;
  }
}

const NON_JSON_MESSAGE = '服务返回了非 JSON 响应，请检查部署代理或 Host 状态';

type ParsedBody = { ok: true; value: unknown } | { ok: false };

async function readJson(response: Response): Promise<ParsedBody> {
  const text = await response.text();
  if (!text) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    /* HTML error pages or SPA fallbacks must never be mistaken for data. */
    return { ok: false };
  }
}

interface HeaderReader {
  get(name: string): string | null;
}

/** Parse RFC 9110 Retry-After (delta-seconds or HTTP-date), falling back to JSON body `retry_after_seconds`. */
export function parseRetryAfterSeconds(
  headers: HeaderReader | undefined,
  body: unknown,
  nowMs = Date.now(),
): number | undefined {
  const rawHeader = headers?.get('Retry-After') ?? headers?.get('retry-after');
  if (typeof rawHeader === 'string') {
    const trimmed = rawHeader.trim();
    if (/^\d+$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (Number.isFinite(seconds) && seconds >= 0) return seconds;
    } else if (trimmed) {
      const parsedMs = Date.parse(trimmed);
      if (Number.isFinite(parsedMs)) {
        return Math.max(0, Math.ceil((parsedMs - nowMs) / 1000));
      }
    }
  }
  const record = (body ?? {}) as Record<string, unknown>;
  if (typeof record.retry_after_seconds === 'number' && Number.isFinite(record.retry_after_seconds) && record.retry_after_seconds >= 0) {
    return Math.ceil(record.retry_after_seconds);
  }
  return undefined;
}

function toError(status: number, path: string, body: unknown, headers?: HeaderReader): ApiError {
  const record = (body ?? {}) as Record<string, unknown>;
  const message =
    typeof record.error === 'string' && record.error ? record.error : `HTTP ${status}`;
  const nowMs = Date.now();
  const retryAfterSeconds = parseRetryAfterSeconds(headers, body, nowMs);
  const retryAfterAt = retryAfterSeconds !== undefined ? nowMs + retryAfterSeconds * 1000 : undefined;
  return new ApiError(message, {
    status,
    path,
    reloadStatus: typeof record.reload_status === 'string' ? record.reload_status : undefined,
    retryAfterSeconds,
    retryAfterAt,
    body,
  });
}

export function formatRetryTime(retryAfterAt: number): string {
  const date = new Date(retryAfterAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Message helper used by views: never show "undefined". */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError && error.rateLimited) {
    const base = error.message && error.message !== 'HTTP 429'
      ? `请求过于频繁（429：${error.message}）`
      : '请求过于频繁（429）';
    if (typeof error.retryAfterAt === 'number' && Number.isFinite(error.retryAfterAt)) {
      const remaining = Math.max(0, Math.ceil((error.retryAfterAt - Date.now()) / 1000));
      const at = formatRetryTime(error.retryAfterAt);
      return remaining > 0
        ? `${base}，请在 ${remaining} 秒后（${at}）重试`
        : `${base}，冷却已结束，现在可以重试`;
    }
    if (typeof error.retryAfterSeconds === 'number' && Number.isFinite(error.retryAfterSeconds)) {
      return error.retryAfterSeconds > 0
        ? `${base}，请在 ${error.retryAfterSeconds} 秒后重试`
        : `${base}，请稍后重试`;
    }
    return `${base}，请稍后重试`;
  }
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string') return error;
  return '操作失败，请重试';
}
