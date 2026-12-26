/* Tests for stale lazy-chunk recovery (ProofMesh #1223). */

import { Suspense, lazy } from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  claimChunkReloadSlot,
  hasRecentChunkReload,
  installChunkLoadRecovery,
  isChunkLoadError,
} from '../src/core/chunkRecovery';

function dispatchPreloadError(target: EventTarget = window): CustomEvent {
  const event = new CustomEvent('vite:preloadError', {
    cancelable: true,
    detail: new Error('Failed to fetch dynamically imported module: /assets/MonitorPage-old.js'),
  });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('isChunkLoadError', () => {
  it('detects dynamic import, Vite CSS preload, and MIME mismatch errors', () => {
    expect(isChunkLoadError(new Error('Failed to fetch dynamically imported module: /assets/a.js'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module: /assets/a.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/MonitorPage.css'))).toBe(true);
    expect(
      isChunkLoadError(
        new Error('Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html"'),
      ),
    ).toBe(true);
    const named = new Error('load failed');
    named.name = 'ChunkLoadError';
    expect(isChunkLoadError(named)).toBe(true);
    expect(
      isChunkLoadError(
        new Error('Route import failed', {
          cause: new Error('Failed to fetch dynamically imported module: /assets/b.js'),
        }),
      ),
    ).toBe(true);
  });

  it('ignores ordinary application render errors', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(new Error('panel exploded'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});

describe('installChunkLoadRecovery', () => {
  it('prevents default and reloads once on the first vite:preloadError', () => {
    let now = 1_000_000;
    const reload = vi.fn();
    const dispose = installChunkLoadRecovery({
      now: () => now,
      pathname: () => '/monitor',
      reload,
    });

    try {
      const event = dispatchPreloadError();
      expect(event.defaultPrevented).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(hasRecentChunkReload({ now: () => now + 1000 })).toBe(true);
      const raw = sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
      expect(raw).not.toBeNull();
      expect(JSON.parse(raw!)).toEqual({ at: now, path: '/monitor' });
    } finally {
      dispose();
    }
  });

  it('prevents duplicate reload when multiple preload errors fire synchronously before unload', () => {
    const reload = vi.fn();
    const dispose = installChunkLoadRecovery({
      now: () => 2_000_000,
      reload,
    });

    try {
      const first = dispatchPreloadError();
      const second = dispatchPreloadError();
      expect(first.defaultPrevented).toBe(true);
      expect(second.defaultPrevented).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it('blocks a second automatic reload within the 60s cooldown window across reloads (no loop)', () => {
    let now = 3_000_000;
    const reloadA = vi.fn();
    const disposeA = installChunkLoadRecovery({ now: () => now, reload: reloadA });
    const first = dispatchPreloadError();
    disposeA();
    expect(first.defaultPrevented).toBe(true);
    expect(reloadA).toHaveBeenCalledTimes(1);

    // Simulate freshly loaded page still failing 15s later (e.g. offline or origin error)
    now += 15_000;
    const reloadB = vi.fn();
    const disposeB = installChunkLoadRecovery({ now: () => now, reload: reloadB });
    try {
      const second = dispatchPreloadError();
      expect(second.defaultPrevented).toBe(false);
      expect(reloadB).not.toHaveBeenCalled();
    } finally {
      disposeB();
    }
  });

  it('allows automatic recovery again after the cooldown window expires', () => {
    let now = 4_000_000;
    const reloadA = vi.fn();
    const disposeA = installChunkLoadRecovery({ now: () => now, reload: reloadA });
    dispatchPreloadError();
    disposeA();
    expect(reloadA).toHaveBeenCalledTimes(1);

    // Advance past 60s cooldown -> a later deployment can auto-recover again
    now += CHUNK_RELOAD_COOLDOWN_MS;
    const reloadB = vi.fn();
    const disposeB = installChunkLoadRecovery({ now: () => now, reload: reloadB });
    try {
      const afterCooldown = dispatchPreloadError();
      expect(afterCooldown.defaultPrevented).toBe(true);
      expect(reloadB).toHaveBeenCalledTimes(1);
    } finally {
      disposeB();
    }
  });

  it('fails closed without crashing or reloading when sessionStorage throws SecurityError', () => {
    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new DOMException('Access is denied for this document.', 'SecurityError');
      }),
      setItem: vi.fn(() => {
        throw new DOMException('Access is denied for this document.', 'SecurityError');
      }),
    };
    const reload = vi.fn();
    const dispose = installChunkLoadRecovery({
      storage: throwingStorage,
      reload,
    });

    try {
      expect(() => dispatchPreloadError()).not.toThrow();
      const event = dispatchPreloadError();
      expect(event.defaultPrevented).toBe(false);
      expect(reload).not.toHaveBeenCalled();
      expect(hasRecentChunkReload({ storage: throwingStorage })).toBe(false);
    } finally {
      dispose();
    }
  });

  it('fails closed without reloading when sessionStorage.setItem throws QuotaExceededError', () => {
    const quotaStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }),
    };
    const reload = vi.fn();
    const dispose = installChunkLoadRecovery({
      storage: quotaStorage,
      reload,
    });

    try {
      const event = dispatchPreloadError();
      expect(event.defaultPrevented).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('recovers gracefully from corrupt JSON stored in sessionStorage', () => {
    sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, '{not-valid-json');
    expect(hasRecentChunkReload()).toBe(false);
    expect(claimChunkReloadSlot({ now: () => 5_000_000, pathname: () => '/workbench' })).toBe(true);
    expect(hasRecentChunkReload({ now: () => 5_001_000 })).toBe(true);
  });
});

describe('ErrorBoundary stale-chunk fallback UI', () => {
  function FailingChunkRoute(): never {
    throw new Error('Failed to fetch dynamically imported module: /assets/WorkbenchPage-old.js');
  }

  it('shows primary "刷新以获取最新版" button on lazy chunk load failure', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary label="页面" heading="页面加载失败" errorTitle="页面加载失败 · ProofMesh">
        <FailingChunkRoute />
      </ErrorBoundary>,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('页面加载失败：Failed to fetch dynamically imported module');
    expect(alert).toHaveTextContent('发布窗口内旧代码分块已失效');
    const reloadButton = screen.getByRole('button', { name: '刷新以获取最新版' });
    expect(reloadButton).toHaveClass('button-primary');
    expect(screen.getByRole('button', { name: '重试渲染' })).toBeInTheDocument();
  });

  it('explains that auto-reload already ran when inside the cooldown window', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    claimChunkReloadSlot({ pathname: () => '/workbench' });

    render(
      <ErrorBoundary label="页面" heading="页面加载失败">
        <FailingChunkRoute />
      </ErrorBoundary>,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('自动刷新后仍未能加载最新代码分块');
    expect(screen.getByRole('button', { name: '刷新以获取最新版' })).toBeInTheDocument();
  });

  it('catches a real React.lazy dynamic import rejection and offers "刷新以获取最新版"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const BrokenLazyRoute = lazy(() =>
      Promise.reject(
        new TypeError('Failed to fetch dynamically imported module: https://example.test/assets/MonitorPage-old.js'),
      ),
    );
    render(
      <ErrorBoundary label="页面" heading="页面加载失败" errorTitle="页面加载失败 · ProofMesh">
        <Suspense fallback={<div>loading</div>}>
          <BrokenLazyRoute />
        </Suspense>
      </ErrorBoundary>,
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('页面加载失败：Failed to fetch dynamically imported module');
    expect(screen.getByRole('button', { name: '刷新以获取最新版' })).toHaveClass('button-primary');
  });

  it('degrades safely when accessing window.sessionStorage getter itself throws SecurityError', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    const reload = vi.fn();
    const dispose = installChunkLoadRecovery({ reload });

    try {
      const event = dispatchPreloadError();
      expect(event.defaultPrevented).toBe(false);
      expect(reload).not.toHaveBeenCalled();

      render(
        <ErrorBoundary label="页面" heading="页面加载失败">
          <FailingChunkRoute />
        </ErrorBoundary>,
      );
      expect(screen.getByRole('button', { name: '刷新以获取最新版' })).toBeInTheDocument();
    } finally {
      dispose();
      if (originalDescriptor) Object.defineProperty(window, 'sessionStorage', originalDescriptor);
    }
  });
});
