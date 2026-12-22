/* Finite retry policy for idempotent reads during deployment windows. */

import { ApiError } from '@/api/client';

export interface RetryReadOptions {
  /** Total number of attempts, including the first request. */
  attempts?: number;
  /** Delay before each retry; the last value repeats if more retries remain. */
  delaysMs?: readonly number[];
  /** Called after a transient failure and before the next attempt. */
  onRetry?: (nextAttempt: number, error: unknown) => void;
}

/** Explicit Host maintenance gate (`503 {"error":"host_maintenance"}`) is not transient. */
export function isMaintenanceError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.message === 'host_maintenance';
}

/** Timeouts and common proxy/rolling-deploy failures are safe to retry for GET. */
export function isTransientReadError(error: unknown): boolean {
  if (error instanceof ApiError) {
    if (isMaintenanceError(error)) return false;
    return error.status === 0 || error.status === 502 || error.status === 503 || error.status === 504;
  }
  return error instanceof TypeError;
}

function abortedError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (delayMs <= 0) return signal.aborted ? Promise.reject(abortedError()) : Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortedError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function retryTransientRead<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  options: RetryReadOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const delays = options.delaysMs ?? [100, 250];
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (signal.aborted) throw abortedError();
    try {
      return await operation(signal);
    } catch (error) {
      lastError = error;
      if (signal.aborted) throw abortedError();
      if (!isTransientReadError(error) || attempt >= attempts) throw error;
      options.onRetry?.(attempt + 1, error);
      const delay = delays[Math.min(attempt - 1, delays.length - 1)] ?? 0;
      await waitForRetry(delay, signal);
    }
  }

  throw lastError;
}
