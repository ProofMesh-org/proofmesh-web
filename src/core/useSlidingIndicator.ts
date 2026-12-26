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

      const root = containerRef.current;
      const maxX = root ? Math.max(0, root.scrollWidth - from.width) : Number.POSITIVE_INFINITY;
      const targetX = Math.min(target.current.x, maxX);
      const dx = targetX - from.x;
      const acceleration = dx * STIFFNESS - velocity.current * DAMPING;
      velocity.current += acceleration * dt;
      from.x += velocity.current * dt;
      from.width = target.current.width;
      from.y = target.current.y;
      from.height = target.current.height;
      if (root) {
        from.x = Math.min(Math.max(0, from.x), maxX);
      }

      if (Math.abs(dx) < STOP_DISTANCE && Math.abs(velocity.current) < STOP_VELOCITY) {
        from.x = targetX;
        from.width = target.current.width;
        from.y = target.current.y;
        from.height = target.current.height;
        velocity.current = 0;
        apply(from);
        frame.current = null;
        return;
      }

      apply(from);
      frame.current = requestAnimationFrame(step);
    };

    lastTime.current = performance.now();
    frame.current = requestAnimationFrame(step);
  }, [apply]);

  const measure = useCallback(() => {
    const root = containerRef.current;
    if (!root) return;
    const active = root.querySelector<HTMLElement>('[aria-current="page"], [aria-selected="true"]');
    const rootRect = root.getBoundingClientRect();
    const activeRect = active?.getBoundingClientRect();
    const width = activeRect?.width ?? 0;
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
    const maxX = Math.max(0, root.scrollWidth - width);
    target.current = {
      x: Math.min(Math.max(0, activeRect.left - rootRect.left + root.scrollLeft - root.clientLeft), maxX),
      y: activeRect.top - rootRect.top + root.scrollTop - root.clientTop,
      width,
      height: activeRect.height,
    };

    const reduceMotion =
      typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!current.current || reduceMotion) {
      current.current = { ...target.current };
      velocity.current = 0;
      apply(current.current);
      settle();
      return;
    }

    current.current.width = target.current.width;
    current.current.y = target.current.y;
    current.current.height = target.current.height;
    apply(current.current);
    runSpring();
  }, [apply, runSpring, settle]);

  const revealActive = useCallback(() => {
    const root = containerRef.current;
    const active = root?.querySelector<HTMLElement>('[aria-current="page"], [aria-selected="true"]');
    if (!root || !active) return;
    const rootRect = root.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const left = activeRect.left - rootRect.left;
    const right = activeRect.right - rootRect.left;
    const padding = 12;
    if (left >= padding && right <= root.clientWidth - padding) return;
    const next = root.scrollLeft + left - Math.max(padding, (root.clientWidth - activeRect.width) / 2);
    const reduceMotion =
      typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof root.scrollTo === 'function') {
      root.scrollTo({ left: Math.max(0, next), behavior: reduceMotion ? 'auto' : 'smooth' });
    } else {
      root.scrollLeft = Math.max(0, next);
    }
  }, []);

  useLayoutEffect(() => {
    measure();
    revealActive();
  }, [activeKey, measure, revealActive]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const observeChildren = () => {
      if (!observer) return;
      observer.observe(root);
      Array.from(root.children).forEach((child) => observer.observe(child));
    };
    observeChildren();
    const mutations = new MutationObserver(() => {
      observeChildren();
      measure();
    });
    mutations.observe(root, { childList: true });
    const onScroll = () => measure();
    root.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);
    const fontsReady = document.fonts?.ready;
    if (fontsReady) void fontsReady.then(measure).catch(() => undefined);

    return () => {
      observer?.disconnect();
      mutations.disconnect();
      root.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', measure);
      settle();
    };
  }, [measure, settle]);

  return containerRef;
}
