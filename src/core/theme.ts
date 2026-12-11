/* Theme + tile-motion preferences (cookie/localStorage parity with the Engine).
 *
 * The Engine persisted the theme as the `proofmesh_theme` cookie so the server
 * could render the first paint in the right palette; the client keeps the same
 * cookie so nothing changes for returning users. Tile motion is opt-in UI state.
 */

import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

const THEME_COOKIE = 'proofmesh_theme';
const TILE_MOTION_KEY = 'proofmesh_tile_motion';

function readTheme(): Theme {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function writeTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = theme;
  document.cookie =
    theme === 'dark' ? `${THEME_COOKIE}=dark; path=/; max-age=31536000; SameSite=Lax` : `${THEME_COOKIE}=light; path=/; max-age=0; SameSite=Lax`;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#15130f' : '#fffdf8');
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => {
    writeTheme(theme);
  }, [theme]);
  const toggle = useCallback(() => setTheme((current) => (current === 'dark' ? 'light' : 'dark')), []);
  return { theme, toggle };
}

export function useTileMotion(enabledByDefault = true): {
  enabled: boolean;
  setEnabled: (value: boolean) => void;
} {
  const [enabled, setEnabledState] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(TILE_MOTION_KEY);
      return stored === null ? enabledByDefault : stored === '1';
    } catch {
      return enabledByDefault;
    }
  });
  const setEnabled = useCallback((value: boolean) => {
    setEnabledState(value);
    try {
      localStorage.setItem(TILE_MOTION_KEY, value ? '1' : '0');
    } catch {
      /* storage may be disabled */
    }
  }, []);
  return { enabled, setEnabled };
}

/** Replays the Metro "Start screen" entrance animation (Engine playStartEntrance). */
export function playStartEntrance(board: HTMLElement | null): void {
  if (!board) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  if (board.hidden) return;
  board.classList.remove('start-enter');
  void board.offsetWidth;
  board.classList.add('start-enter');
  window.setTimeout(() => board.classList.remove('start-enter'), 1050);
}

const IDENTITY_TRANSFORM = /^matrix\(1, 0, 0, 1, 0, 0\)$/;

export interface CapturedTileTrack {
  track: HTMLElement;
  transform: string;
}

/** 关闭前抓取正在 peek 的 track transform（必须在状态切换前调用）。 */
export function captureTileTracks(scope: HTMLElement | null, selector: string): CapturedTileTrack[] {
  if (!scope || typeof window === 'undefined') return [];
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return [];
  const captured: CapturedTileTrack[] = [];
  for (const track of scope.querySelectorAll<HTMLElement>(selector)) {
    const transform = window.getComputedStyle(track).transform;
    if (!transform || transform === 'none' || IDENTITY_TRANSFORM.test(transform)) continue;
    captured.push({ track, transform });
  }
  return captured;
}

/**
 * 用 inline animation:none + transform 过渡把抓到的 track 滑回默认面。
 * 返回 420（需要等待）；没有可动画的 track 返回 0。
 */
export function settleCapturedTracks(captured: CapturedTileTrack[]): number {
  if (!captured.length || typeof window === 'undefined') return 0;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0;
  const active = captured.filter(({ track }) => track.isConnected);
  if (!active.length) return 0;
  for (const { track, transform } of active) {
    track.style.animation = 'none';
    track.style.transition = 'none';
    track.style.transform = transform;
  }
  for (const { track } of active) void track.offsetWidth;
  for (const { track } of active) {
    track.style.transition = 'transform 420ms cubic-bezier(0.1, 0.9, 0.2, 1)';
    track.style.transform = 'none';
  }
  window.setTimeout(() => {
    for (const { track } of active) {
      track.style.removeProperty('animation');
      track.style.removeProperty('transform');
      track.style.removeProperty('transition');
    }
  }, 500);
  return 420;
}
