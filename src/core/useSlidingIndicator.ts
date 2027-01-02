import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

interface IndicatorTarget {
  x: number;
  y: number;
  width: number;
  height: number;
}

const STIFFNESS = 240;
const DAMPING = 16;
const STOP_DISTANCE = 0.25;
const STOP_VELOCITY = 0.25;

/**
 * Spring-driven selection pill shared by nav and tab groups.
 *
 * Only x is sprung. Width is applied immediately: animating from the previous
 * tab's width to the next one leaves a visible white edge trailing beside the
 * active label while the old width shrinks.
 */
export function useSlidingIndicator<T extends HTMLElement = HTMLElement>(activeKey: unknown) {
  const containerRef = useRef<T>(null);
  const current = useRef<IndicatorTarget | null>(null);
  const target = useRef<IndicatorTarget>({ x: 0, y: 0, width: 0, height: 0 });
  const velocity = useRef(0);
  const frame = useRef<number | null>(null);
  const lastTime = useRef(0);
  const maxLeft = useRef(0);
  const pill = useRef<HTMLElement | null>(null);

  const apply = useCallback((value: IndicatorTarget) => {
    const root = containerRef.current;
    if (!root) return;
    root.style.setProperty('--indicator-left', `${value.x}px`);
    root.style.setProperty('--indicator-width', `${Math.max(0, value.width)}px`);
    root.style.setProperty('--indicator-top', `${value.y}px`);
    root.style.setProperty('--indicator-height', `${Math.max(0, value.height)}px`);
    root.style.setProperty('--indicator-opacity', value.width > 0 ? '1' : '0');
  }, []);

  const settle = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    pill.current?.style.removeProperty('transform');
  }, []);

  // The parent variables always describe the final position. Override only
  // the pill transform during flight, never a variable inherited by its siblings.
  const move = useCallback((x: number) => {
    if (pill.current) pill.current.style.transform = `translate3d(${x}px, 0, 0)`;
  }, []);

  const runSpring = useCallback(() => {
    if (frame.current !== null) return;

    const step = (now: number) => {
      const from = current.current;
      if (!from) {
        frame.current = null;
        return;
      }
      const dt = Math.min(0.032, Math.max(0.001, (now - lastTime.current) / 1000));
      lastTime.current = now;

      // Never read layout in a frame. The container and its links are
      // observed, and horizontal scrolling does not move their content coordinates.
      const targetX = target.current.x;
      const dx = targetX - from.x;
      const acceleration = dx * STIFFNESS - velocity.current * DAMPING;
      velocity.current += acceleration * dt;
      from.x = Math.min(Math.max(0, from.x + velocity.current * dt), maxLeft.current);

      if (Math.abs(dx) < STOP_DISTANCE && Math.abs(velocity.current) < STOP_VELOCITY) {
        from.x = targetX;
        velocity.current = 0;
        pill.current?.style.removeProperty('transform');
        frame.current = null;
        return;
      }

      move(from.x);
      frame.current = requestAnimationFrame(step);
    };

    lastTime.current = performance.now();
    frame.current = requestAnimationFrame(step);
  }, [move]);

  const measure = useCallback((reveal: 'navigation' | 'resize' | null = null) => {
    const root = containerRef.current;
    if (!root) return;
    pill.current = root.querySelector<HTMLElement>('.sliding-indicator');
    const active = root.querySelector<HTMLElement>(
      '[aria-current="page"], [aria-selected="true"], [aria-pressed="true"]',
    );
    const rootRect = root.getBoundingClientRect();
    const activeRect = active?.getBoundingClientRect();
    const width = activeRect?.width ?? 0;
    const scrollWidth = root.scrollWidth;
    const clientWidth = root.clientWidth;
    const scrollLeft = root.scrollLeft;
    const reduceMotion =
      typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Finish geometry reads before writing styles or revealing the focused
    // link. On resize keyboard focus may be on a different link.
    let next: number | undefined;
    if (reveal && scrollWidth > clientWidth) {
      const focused = reveal === 'resize' ? root.querySelector<HTMLElement>('a:focus, [role="tab"]:focus, button:focus') : null;
      const rect = focused && focused !== active ? focused.getBoundingClientRect() : activeRect;
      if (rect) {
        const left = rect.left - rootRect.left;
        const padding = 12;
        if (left < padding || rect.right - rootRect.left > clientWidth - padding) {
          const centered = scrollLeft + left - Math.max(padding, (clientWidth - rect.width) / 2);
          next = Math.min(scrollWidth - clientWidth, Math.max(0, centered));
        }
      }
    }
    maxLeft.current = Math.max(0, scrollWidth - width);
    if (activeRect) {
      target.current = {
        x: Math.min(Math.max(0, activeRect.left - rootRect.left + scrollLeft - root.clientLeft), maxLeft.current),
        y: activeRect.top - rootRect.top + root.scrollTop - root.clientTop,
        width,
        height: activeRect.height,
      };
    }
    if (next !== undefined && Math.abs(next - scrollLeft) >= 0.5) {
      if (typeof root.scrollTo === 'function') {
        root.scrollTo({ left: next, behavior: reveal === 'resize' || reduceMotion ? 'auto' : 'smooth' });
      } else {
        root.scrollLeft = next;
      }
    }
    if (!activeRect) {
      // Routes such as /account have no primary-navigation tab. Hide the pill
      // without forgetting where it last was, so the next click continues from
      // that position instead of flying in from the first tab.
      const last = current.current;
      apply(last ? { ...last, width: 0, height: 0 } : { x: 0, y: 0, width: 0, height: 0 });
      velocity.current = 0;
      settle();
      return;
    }
    apply(target.current);
    if (!current.current || reduceMotion || !pill.current ||
        (Math.abs(current.current.x - target.current.x) < STOP_DISTANCE && Math.abs(velocity.current) < STOP_VELOCITY)) {
      current.current = { ...target.current };
      velocity.current = 0;
      settle();
      return;
    }

    current.current = { ...target.current, x: Math.min(current.current.x, maxLeft.current) };
    move(current.current.x);
    runSpring();
  }, [apply, move, runSpring, settle]);

  useLayoutEffect(() => {
    measure('navigation');
  }, [activeKey, measure]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const update = () => measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    const observeChildren = () => {
      if (!observer) return;
      observer.observe(root);
      Array.from(root.children).forEach((child) => {
        if (!child.classList.contains('sliding-indicator')) observer.observe(child);
      });
    };
    observeChildren();
    const mutations = new MutationObserver(() => {
      observeChildren();
      measure();
    });
    mutations.observe(root, { childList: true });
    const onResize = () => measure('resize');
    window.addEventListener('resize', onResize);
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    motion?.addEventListener?.('change', update);
    const fontsReady = document.fonts?.ready;
    if (fontsReady) void fontsReady.then(update).catch(() => undefined);

    return () => {
      observer?.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', onResize);
      motion?.removeEventListener?.('change', update);
      settle();
    };
  }, [measure, settle]);

  return containerRef;
}
