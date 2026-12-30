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
  code?: string;
  reloadStatus?: string;
  retryAfterSeconds?: number;
  retryAfterAt?: number;
  body?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly path: string;
  readonly code?: string;
  readonly reloadStatus?: string;
  readonly retryAfterSeconds?: number;
  readonly retryAfterAt?: number;
  readonly body?: unknown;

  constructor(message: string, options: ApiErrorOptions) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status;
    this.path = options.path;
    this.code = options.code;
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
  /** Skip attaching the Authorization Bearer header (e.g. cookie-only session probes). */
  omitAuth?: boolean;
}

type CacheEntry = { etag: string; value: unknown };

function staleSessionAbort(): DOMException {
  return new DOMException('Session invalidated', 'AbortError');
}

export class ApiClient {
  private cache = new Map<string, CacheEntry>();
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
  }

  async get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const { signal, timeoutMs = GET_TIMEOUT_MS, noCache, omitAuth, localAuthError } = options;
    const headers: Record<string, string> = {};
    const requestGeneration = this.generation;
    const token = omitAuth ? '' : this.readToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    // In-flight reads retain the old map when the UI changes identity.
    const cache = this.cache;
    const cached = noCache ? undefined : cache.get(path);
    if (cached) headers['If-None-Match'] = cached.etag;

    let timedOut = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const abort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', abort, { once: true });
    }

    try {
      const response = await fetch(this.base() + path, {
        headers,
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      });
      if (requestGeneration !== this.generation) throw staleSessionAbort();
      if (response.status === 304 && cached) return cached.value as T;
      const parsed = await readJson(response);
      if (requestGeneration !== this.generation) throw staleSessionAbort();
      if (response.status === 401 || response.status === 403) {
        cache.delete(path);
        if (!localAuthError) this.onUnauthorized?.(response.status, path);
      }
      if (!response.ok) {
        throw toError(response.status, path, parsed.ok ? parsed.value : {}, response.headers);
      }
      if (!parsed.ok) {
        throw new ApiError(NON_JSON_MESSAGE, { status: response.status, path });
      }
      const body = parsed.value;
      if (!noCache && response.status === 200) {
        const etag = response.headers.get('ETag');
        if (etag) cache.set(path, { etag, value: body });
        else cache.delete(path);
      }
      return body as T;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        if (timedOut && !signal?.aborted && requestGeneration === this.generation) {
          throw new ApiError('请求超时，请检查网络或 Host 状态', { status: 0, path });
        }
        throw error;
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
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

    let body: BodyInit | undefined;
    if (method !== 'DELETE') {
      const jsonText = JSON.stringify(data ?? {});
      const rawBytes = UTF8_ENCODER.encode(jsonText) as Uint8Array<ArrayBuffer>;
      if (rawBytes.byteLength > MAX_UNCOMPRESSED_JSON_BODY_BYTES) {
        throw new ApiError(
          `请求载荷体积（${(rawBytes.byteLength / (1024 * 1024)).toFixed(2)} MiB）超过 32.0 MiB 未压缩上限（413），请精简或拆分提交内容`,
          { status: 413, path },
        );
      }
      if (rawBytes.byteLength > GZIP_REQUEST_THRESHOLD_BYTES && typeof CompressionStream === 'function') {
        const compressed = await gzipBytes(rawBytes);
        if (compressed.byteLength > MAX_COMPRESSED_JSON_BODY_BYTES) {
          throw new ApiError(
            `请求载荷在 gzip 压缩后（${(compressed.byteLength / (1024 * 1024)).toFixed(2)} MiB）仍超过 16.0 MiB 网关上限（413），请精简或分批提交`,
            { status: 413, path },
          );
        }
        headers['Content-Encoding'] = 'gzip';
        body = compressed;
      } else {
        body = jsonText;
      }
    }

    const response = await fetch(this.base() + path, {
      method,
      headers,
      body,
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

/** Auto-compress JSON bodies larger than 64 KiB via `CompressionStream('gzip')`. */
export const GZIP_REQUEST_THRESHOLD_BYTES = 64 * 1024;
/** Host streaming decompression hard cap (`GRAYSCALE_CONTRACT` §1: 32 MiB). */
export const MAX_UNCOMPRESSED_JSON_BODY_BYTES = 32 * 1024 * 1024;
/** Host / reverse-proxy compressed request body hard cap (`GRAYSCALE_CONTRACT` §1: 16 MiB). */
export const MAX_COMPRESSED_JSON_BODY_BYTES = 16 * 1024 * 1024;

const UTF8_ENCODER = new TextEncoder();

async function gzipBytes(rawBytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();

  const chunks: Uint8Array[] = [];
  let totalLength = 0;

  const writeTask = (async () => {
    await writer.write(rawBytes);
    await writer.close();
  })();

  const readTask = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        totalLength += value.byteLength;
      }
    }
  })();

  await Promise.all([writeTask, readTask]);

  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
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

const KNOWN_VERIFICATION_ERROR_CODES = [
  'PMEV_GRAYSCALE_INFLIGHT_LIMIT',
  'definitions_budget_exceeded',
  'pmev_grayscale_unavailable',
] as const;

export type KnownVerificationErrorCode = (typeof KNOWN_VERIFICATION_ERROR_CODES)[number];

function detectKnownVerificationCode(raw: string | undefined): KnownVerificationErrorCode | undefined {
  if (!raw) return undefined;
  for (const code of KNOWN_VERIFICATION_ERROR_CODES) {
    if (raw === code || raw.includes(code)) return code;
  }
  return undefined;
}

function toError(status: number, path: string, body: unknown, headers?: HeaderReader): ApiError {
  const record = (body ?? {}) as Record<string, unknown>;
  const nestedError =
    typeof record.error === 'object' && record.error !== null
      ? (record.error as Record<string, unknown>)
      : undefined;
  const rawMessage =
    typeof record.error === 'string' && record.error
      ? record.error
      : typeof nestedError?.message === 'string' && nestedError.message
        ? nestedError.message
        : typeof record.message === 'string' && record.message
          ? record.message
          : '';
  const explicitCode =
    typeof record.code === 'string' && record.code
      ? record.code
      : typeof record.error_code === 'string' && record.error_code
        ? record.error_code
        : typeof nestedError?.code === 'string' && nestedError.code
          ? nestedError.code
          : undefined;
  const code = explicitCode ?? detectKnownVerificationCode(rawMessage);
  const message = rawMessage || explicitCode || `HTTP ${status}`;
  const nowMs = Date.now();
  const retryAfterSeconds = parseRetryAfterSeconds(headers, body, nowMs);
  const retryAfterAt = retryAfterSeconds !== undefined ? nowMs + retryAfterSeconds * 1000 : undefined;
  return new ApiError(message, {
    status,
    path,
    code,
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

function formatRetrySuffix(error: ApiError): string {
  if (typeof error.retryAfterAt === 'number' && Number.isFinite(error.retryAfterAt)) {
    const remaining = Math.max(0, Math.ceil((error.retryAfterAt - Date.now()) / 1000));
    const at = formatRetryTime(error.retryAfterAt);
    return remaining > 0
      ? `请在 ${remaining} 秒后（${at}）重试`
      : '冷却已结束，现在可以重试';
  }
  if (typeof error.retryAfterSeconds === 'number' && Number.isFinite(error.retryAfterSeconds)) {
    return error.retryAfterSeconds > 0
      ? `请在 ${error.retryAfterSeconds} 秒后重试`
      : '请稍后重试';
  }
  return '请等待当前在途作业完成后重试';
}

export interface StructuredVerificationErrorInfo {
  code: KnownVerificationErrorCode;
  status?: number;
  title: string;
  badge: string;
  guidance: string;
  detail?: string;
}

/** Extracts structured PMEV grayscale guidance from an HTTP `ApiError` or MCP `Error`. */
export function describeVerificationError(error: unknown): StructuredVerificationErrorInfo | null {
  const apiErr = error instanceof ApiError ? error : null;
  const rawMsg = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const bodyRecord =
    apiErr && apiErr.body && typeof apiErr.body === 'object'
      ? (apiErr.body as Record<string, unknown>)
      : undefined;
  const bodyDetail =
    typeof bodyRecord?.detail === 'string' && bodyRecord.detail.trim()
      ? bodyRecord.detail.trim()
      : typeof bodyRecord?.message === 'string' && bodyRecord.message.trim() && bodyRecord.message.trim() !== apiErr?.code
        ? bodyRecord.message.trim()
        : undefined;
  const known =
    detectKnownVerificationCode(apiErr?.code)
    ?? detectKnownVerificationCode(rawMsg)
    ?? (typeof bodyRecord?.error === 'string' ? detectKnownVerificationCode(bodyRecord.error) : undefined);
  if (!known) return null;

  if (known === 'PMEV_GRAYSCALE_INFLIGHT_LIMIT') {
    const retryHint = apiErr ? formatRetrySuffix(apiErr) : '请等待当前在途作业完成后重试';
    const extra = rawMsg && rawMsg !== known ? rawMsg : bodyDetail;
    return {
      code: known,
      status: apiErr?.status ?? 429,
      title: 'PMEV 灰测在途并发已达上限',
      badge: `${apiErr?.status ?? 429} · PMEV_GRAYSCALE_INFLIGHT_LIMIT`,
      guidance: `同一成员同时最多允许 1 单 PMEV 大作业（> 2.0 MiB 单文件或多文件模块包）在途，全站同时最多允许 3 单多文件 DAG 作业在途；${retryHint}。`,
      detail: extra,
    };
  }

  if (known === 'definitions_budget_exceeded') {
    const extra = rawMsg && rawMsg !== known ? rawMsg : bodyDetail;
    return {
      code: known,
      status: apiErr?.status ?? 400,
      title: '定义模块体积预算超限',
      badge: `${apiErr?.status ?? 400} · definitions_budget_exceeded`,
      guidance: '多文件清单中 role="definitions" 的定义模块源码总和不得超过 2.0 MiB（2,097,152 B）。请将定理与引理证明移入 role="proof" 的证明模块后再提交。',
      detail: extra,
    };
  }

  const extra = rawMsg && rawMsg !== known ? rawMsg : bodyDetail;
  return {
    code: known,
    status: apiErr?.status ?? 503,
    title: 'PMEV 灰测边缘验证通道暂不可用',
    badge: `${apiErr?.status ?? 503} · pmev_grayscale_unavailable`,
    guidance: 'PMEV 灰测边缘服务暂时不可达；为保证大文件与双回执密钥安全，灰测请求不会自动降级至旧验证池，请稍后重试。',
    detail: extra,
  };
}

/** Message helper used by views: never show "undefined". */
export function errorMessage(error: unknown): string {
  const structured = describeVerificationError(error);
  if (structured) {
    const detailPart = structured.detail ? `（${structured.detail}）` : '';
    return `${structured.title}（${structured.badge}）：${structured.guidance}${detailPart}`;
  }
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
