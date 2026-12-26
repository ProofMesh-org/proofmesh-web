/* Stale lazy-chunk recovery during multi-release deployments (ProofMesh #1223).
 *
 * Complementary to server-side previous-bundle retention (4ca5a9ec): if a tab
 * stays open across >= 2 releases or a proxy serves HTML instead of a hashed
 * JS/CSS chunk, Vite fires `vite:preloadError` on `window`.
 *
 * Guard rails:
 *   - At most ONE automatic reload per tab within CHUNK_RELOAD_COOLDOWN_MS (60s),
 *     tracked in sessionStorage so genuine outages can never trigger a reload loop.
 *   - If sessionStorage is unavailable or throws (e.g. SecurityError in locked-down
 *     or sandboxed contexts), fail closed without auto-reloading and let the route
 *     ErrorBoundary offer a manual "刷新以获取最新版" button.
 */

export const CHUNK_RELOAD_STORAGE_KEY = 'proofmesh:chunk-reload:v1';
export const CHUNK_RELOAD_COOLDOWN_MS = 60_000;
const CLOCK_SKEW_TOLERANCE_MS = 5_000;

export interface ChunkReloadRecord {
  at: number;
  path?: string;
}

export interface ChunkStorageOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: () => number;
  cooldownMs?: number;
}

export interface ChunkRecoveryOptions extends ChunkStorageOptions {
  target?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  pathname?: () => string;
  reload?: () => void;
}

const CHUNK_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS for/i,
  /Loading (?:CSS )?chunk [\w-]+ failed/i,
  /Expected a JavaScript(?:-or-Wasm)? module script/i,
  /Failed to load module script/i,
  /Strict MIME type checking is enforced for module scripts/i,
];

/** Returns true when an error (or its nested cause) looks like a failed lazy JS/CSS chunk load. */
export function isChunkLoadError(error: unknown, depth = 0): boolean {
  if (!error || depth > 3) return false;
  if (typeof error === 'string') {
    return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(error));
  }
  if (typeof error === 'object') {
    const candidate = error as { name?: unknown; message?: unknown; cause?: unknown };
    if (candidate.name === 'ChunkLoadError') return true;
    if (
      typeof candidate.message === 'string' &&
      CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(candidate.message as string))
    ) {
      return true;
    }
    if (candidate.cause !== undefined && candidate.cause !== error) {
      return isChunkLoadError(candidate.cause, depth + 1);
    }
  }
  return false;
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function parseRecord(raw: string | null): ChunkReloadRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ChunkReloadRecord> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) return null;
    return {
      at: parsed.at,
      path: typeof parsed.path === 'string' ? parsed.path : undefined,
    };
  } catch {
    return null;
  }
}

function isWithinCooldown(record: ChunkReloadRecord | null, nowMs: number, cooldownMs: number): boolean {
  if (!record) return false;
  const elapsed = nowMs - record.at;
  return elapsed >= -CLOCK_SKEW_TOLERANCE_MS && elapsed < cooldownMs;
}

/** True when this tab already attempted an automatic chunk recovery reload within the cooldown window. */
export function hasRecentChunkReload(options: ChunkStorageOptions = {}): boolean {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage) return false;
  const nowMs = (options.now ?? Date.now)();
  const cooldownMs = options.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;
  try {
    const record = parseRecord(storage.getItem(CHUNK_RELOAD_STORAGE_KEY));
    return isWithinCooldown(record, nowMs, cooldownMs);
  } catch {
    return false;
  }
}

/**
 * Attempts to reserve the single-shot reload slot in sessionStorage.
 * Returns true iff storage is writable AND the tab is outside the cooldown window.
 */
export function claimChunkReloadSlot(
  options: ChunkStorageOptions & { pathname?: () => string } = {},
): boolean {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage) return false;
  const nowMs = (options.now ?? Date.now)();
  const cooldownMs = options.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;
  const path = (options.pathname ?? (() => (typeof window !== 'undefined' ? window.location.pathname : '/')))();

  try {
    const existing = parseRecord(storage.getItem(CHUNK_RELOAD_STORAGE_KEY));
    if (isWithinCooldown(existing, nowMs, cooldownMs)) return false;
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, JSON.stringify({ at: nowMs, path }));
    return true;
  } catch {
    /* Fail closed when sessionStorage throws SecurityError/QuotaExceededError:
       never auto-reload without a persisted guard against reload loops. */
    return false;
  }
}

/**
 * Registers Vite's `vite:preloadError` listener for single-shot stale-chunk recovery.
 * Returns a disposer function that removes the listener.
 */
export function installChunkLoadRecovery(options: ChunkRecoveryOptions = {}): () => void {
  const target = options.target ?? (typeof window !== 'undefined' ? window : null);
  if (!target) return () => {};

  const reload = options.reload ?? (() => window.location.reload());
  let reloading = false;

  const onPreloadError = (event: Event): void => {
    if (reloading) {
      event.preventDefault();
      return;
    }
    const acquired = claimChunkReloadSlot({
      storage: options.storage,
      now: options.now,
      cooldownMs: options.cooldownMs,
      pathname: options.pathname,
    });
    if (!acquired) return;
    reloading = true;
    event.preventDefault();
    reload();
  };

  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
}
