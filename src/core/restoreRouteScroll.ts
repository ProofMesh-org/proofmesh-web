/**
 * A route can initially be shorter than its saved offset. Check on the next
 * frame, then only on size changes. User input and the task directory's own
 * restoration always take priority over the page-level scroll position.
 */
export function restoreRouteScroll(saved: number) {
  let stopped = false;
  let frame: number | undefined;
  let fallback: number | undefined;
  let observer: ResizeObserver | undefined;
  const timeout = window.setTimeout(stop, 3_000);
  const events = ['wheel', 'touchstart', 'keydown', 'pointerdown', 'proofmesh:directory-restored'];

  function stop() {
    if (stopped) return;
    stopped = true;
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    window.clearTimeout(timeout);
    window.clearTimeout(fallback);
    observer?.disconnect();
    for (const type of events) window.removeEventListener(type, stop);
  }

  function schedule() {
    if (!stopped && frame === undefined) frame = window.requestAnimationFrame(attempt);
  }

  function attempt() {
    frame = undefined;
    if (stopped) return;
    if (saved <= 0 || document.documentElement.scrollHeight - window.innerHeight >= saved) {
      window.scrollTo(0, saved);
      stop();
    } else if (typeof ResizeObserver !== 'undefined') {
      if (observer) return;
      observer = new ResizeObserver(schedule);
      observer.observe(document.body);
      observer.observe(document.documentElement);
    } else {
      fallback = window.setTimeout(schedule, 100);
    }
  }

  for (const type of events) window.addEventListener(type, stop, { passive: true, once: true });
  schedule();
  return stop;
}
