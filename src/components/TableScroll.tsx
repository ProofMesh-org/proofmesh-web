/* 横向滚动容器 + PR #195 式滑轨（React 版）。
 *
 * The Engine's wireScrollRail() injected a `.scroll-rail` after every overflowing
 * `.table-wrap`. The React port renders it declaratively and keeps the behaviour:
 * rail only appears when the table actually overflows, thumb drag / track click /
 * keyboard arrows, aria-controls, and cleanup on unmount.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

const MIN_THUMB_RATIO = 0.12;
const KEY_STEP = 40;

export interface TableScrollProps {
  /** Wrapper id (kept for the Engine CSS/DOM contract: #live-members, #live-workers…). */
  id?: string;
  /** Extra wrapper classes (e.g. `wide`). `table-wrap` is always applied. */
  className?: string;
  /** Keep every cell on a single line (the table scrolls horizontally instead). */
  nowrap?: boolean;
  children: ReactNode;
}

interface RailState {
  overflow: boolean;
  thumbWidth: number;
  thumbLeft: number;
  scrollLeft: number;
  max: number;
}

const INITIAL: RailState = { overflow: false, thumbWidth: 0, thumbLeft: 0, scrollLeft: 0, max: 0 };

export function TableScroll({ id, className, nowrap, children }: TableScrollProps) {
  const generated = useId().replace(/:/g, '');
  const wrapId = id || `table-scroll-${generated}`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startX: number; startLeft: number } | null>(null);
  const [rail, setRail] = useState<RailState>(INITIAL);

  const sync = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const max = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
    const overflow = max > 1;
    if (!overflow) {
      setRail(INITIAL);
      return;
    }
    const ratio = Math.max(wrap.clientWidth / Math.max(wrap.scrollWidth, 1), MIN_THUMB_RATIO);
    const travel = 100 - ratio * 100;
    setRail({
      overflow,
      thumbWidth: ratio * 100,
      thumbLeft: max ? (wrap.scrollLeft / max) * travel : 0,
      scrollLeft: Math.round(wrap.scrollLeft),
      max,
    });
  }, []);

  useLayoutEffect(() => {
    sync();
  }, [sync, children]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    wrap.addEventListener('scroll', sync, { passive: true });
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => sync());
    observer?.observe(wrap);
    if (wrap.firstElementChild) observer?.observe(wrap.firstElementChild);
    // 表格从空状态切到 <table>、或表头/列变化时，重新观察新的第一个子节点。
    const childObserver =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(() => {
            observer?.disconnect();
            observer?.observe(wrap);
            if (wrap.firstElementChild) observer?.observe(wrap.firstElementChild);
            sync();
          });
    childObserver?.observe(wrap, { childList: true });
    window.addEventListener('resize', sync);
    return () => {
      wrap.removeEventListener('scroll', sync);
      observer?.disconnect();
      childObserver?.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, [sync]);

  const scrollTo = (clientX: number) => {
    const wrap = wrapRef.current;
    const railEl = railRef.current;
    if (!wrap || !railEl) return;
    const rect = railEl.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    wrap.scrollLeft = ratio * (wrap.scrollWidth - wrap.clientWidth);
  };

  const onThumbPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    drag.current = { startX: event.clientX, startLeft: wrap.scrollLeft };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is optional */
    }
    event.preventDefault();
  };

  const onThumbPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    const wrap = wrapRef.current;
    const railEl = railRef.current;
    const thumb = thumbRef.current;
    if (!current || !wrap || !railEl || !thumb) return;
    const travel = railEl.clientWidth - thumb.offsetWidth;
    const max = wrap.scrollWidth - wrap.clientWidth;
    if (travel > 0) wrap.scrollLeft = current.startLeft + (event.clientX - current.startX) * (max / travel);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    drag.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* already released */
    }
  };

  const onRailPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target === thumbRef.current) return;
    scrollTo(event.clientX);
    railRef.current?.focus();
    event.preventDefault();
  };

  const onRailKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const max = wrap.scrollWidth - wrap.clientWidth;
    if (event.key === 'ArrowRight') wrap.scrollLeft = Math.min(max, wrap.scrollLeft + KEY_STEP);
    else if (event.key === 'ArrowLeft') wrap.scrollLeft = Math.max(0, wrap.scrollLeft - KEY_STEP);
    else if (event.key === 'Home') wrap.scrollLeft = 0;
    else if (event.key === 'End') wrap.scrollLeft = max;
    else return;
    event.preventDefault();
  };

  return (
    <>
      <div
        ref={wrapRef}
        id={wrapId}
        className={`table-wrap${nowrap ? ' table-nowrap' : ''}${rail.overflow ? ' rail-active' : ''}${className ? ` ${className}` : ''}`}
      >
        {children}
      </div>
      <div
        ref={railRef}
        className="scroll-rail"
        hidden={!rail.overflow}
        tabIndex={rail.overflow ? 0 : -1}
        role="scrollbar"
        aria-orientation="horizontal"
        aria-label="横向滚动"
        aria-controls={wrapId}
        aria-valuemin={0}
        aria-valuemax={rail.max}
        aria-valuenow={rail.scrollLeft}
        onPointerDown={onRailPointerDown}
        onKeyDown={onRailKeyDown}
      >
        <div
          ref={thumbRef}
          className="scroll-thumb"
          style={{ width: `${rail.thumbWidth}%`, left: `${rail.thumbLeft}%` }}
          onPointerDown={onThumbPointerDown}
          onPointerMove={onThumbPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
      </div>
    </>
  );
}
