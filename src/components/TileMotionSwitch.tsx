/* 动态磁贴开关（集群概览 / 任务工作台共用）。
 *
 * 两个开关在 Engine 里共享同一个偏好并互相同步（dashboard.py bindTileMotionSync），
 * 这里保持相同语义；但“关闭时滑回默认面”的 scope 必须落在各自的 board 上：
 *   - 集群概览：scope=#live-board, selector=#kpis .tile-track
 *   - 任务工作台：scope=#workspace, selector=#counts .state-tile .tile-track
 * 不要用全局 .tile-track，否则会把另一个页面的磁贴串进来。
 *
 * 不用原生 checkbox：它的 checked 会被浏览器提前翻转，CSS 动画瞬间被移除，无法做
 * 回默认面的动画。这里用 button[role=switch] 驱动 board 的 data-tile-motion，
 * 关闭时先把 peek 动画倒回 0，再关状态。
 */

import { useEffect, useRef, useState, type RefObject } from 'react';
import { captureTileTracks, settleCapturedTracks, useTileMotion } from '@/core/theme';

export interface TileMotionSwitchProps {
  id: string;
  label: string;
  /** Board element that owns this page's animated tracks. */
  scopeRef: RefObject<HTMLElement | null>;
  /** Selector for the animated tracks inside the scope. */
  trackSelector: string;
}

export function TileMotionSwitch({ id, label, scopeRef, trackSelector }: TileMotionSwitchProps) {
  const { enabled, setEnabled } = useTileMotion();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    scopeRef.current?.setAttribute('data-tile-motion', enabled ? 'on' : 'off');
  }, [enabled, scopeRef]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      // 切页/卸载时关闭意图不能丢：pending 中也要落盘为 off。
      if (pendingRef.current) {
        pendingRef.current = false;
        setEnabled(false);
      }
    },
    [setEnabled],
  );

  const toggle = () => {
    if (pending) return;
    if (!enabled) {
      setEnabled(true);
      return;
    }
    const captured = captureTileTracks(scopeRef.current, trackSelector);
    const duration = settleCapturedTracks(captured);
    if (!duration) {
      setEnabled(false);
      return;
    }
    pendingRef.current = true;
    setPending(true);
    timer.current = window.setTimeout(() => {
      pendingRef.current = false;
      setPending(false);
      setEnabled(false);
    }, duration + 30);
  };

  return (
    <label htmlFor={id} className="tile-motion">
      <button
        type="button"
        id={id}
        className="tile-motion-switch"
        role="switch"
        aria-checked={enabled}
        aria-busy={pending}
        aria-label={label}
        onClick={toggle}
      />
      {label}
    </label>
  );
}
