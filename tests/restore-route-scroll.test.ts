import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { restoreRouteScroll } from '../src/core/restoreRouteScroll';

describe('restoring a long route after Back', () => {
  const scroll = vi.fn();
  const disconnect = vi.fn();
  let grew: () => void;
  let stop: (() => void) | undefined;
  let available: number;
  let reads: number;

  beforeEach(() => {
    vi.useFakeTimers();
    available = 10;
    reads = 0;
    vi.stubGlobal('scrollTo', scroll);
    vi.stubGlobal('ResizeObserver', class {
      constructor(schedule: () => void) { grew = schedule; }
      observe() {}
      disconnect = disconnect;
    });
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => {
      reads++;
      return innerHeight + available;
    });
  });
  afterEach(() => {
    stop?.();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('does not poll layout while waiting and coalesces size notifications', () => {
    stop = restoreRouteScroll(400);
    vi.advanceTimersByTime(1_000);
    expect(reads).toBe(1);
    expect(scroll).not.toHaveBeenCalled();
    available = 520;
    grew();
    grew();
    vi.advanceTimersByTime(40);
    expect(reads).toBe(2);
    expect(scroll).toHaveBeenCalledExactlyOnceWith(0, 400);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it.each(['wheel', 'touchstart', 'pointerdown', 'keydown', 'proofmesh:directory-restored'])(
    'does not move the page after %s', (event) => {
      stop = restoreRouteScroll(400);
      vi.advanceTimersByTime(50);
      available = 550;
      grew();
      window.dispatchEvent(new Event(event));
      vi.advanceTimersByTime(50);
      expect(scroll).not.toHaveBeenCalled();
      expect(disconnect).toHaveBeenCalledTimes(1);
    },
  );

  it('disconnects on timeout even when an obsolete size notification arrives later', () => {
    stop = restoreRouteScroll(400);
    vi.advanceTimersByTime(3_100);
    available = 580;
    grew();
    vi.advanceTimersByTime(100);
    expect(scroll).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('retains a bounded fallback for browsers without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    stop = restoreRouteScroll(400);
    vi.advanceTimersByTime(50);
    available = 550;
    vi.advanceTimersByTime(170);
    expect(scroll).toHaveBeenCalledExactlyOnceWith(0, 400);
  });
});
