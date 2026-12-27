import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/dom';

/*
 * Most page tests wait for an element that only appears after 2–4 chained
 * bootstrap requests (`/api/web/bootstrap` → `/api/health` → `/api/runtime` or
 * `/auth/github/session` → data). The Testing Library default of 1000 ms for
 * `findBy*` is too tight when the full suite runs one worker per test file on a
 * loaded CI machine; the tests then fail with wait timeouts even though the
 * product behaves correctly. Raise the wait window (no retries) so slow boot
 * chains keep every assertion instead of masking them with a retry.
 */
configure({ asyncUtilTimeout: 5000 });

// jsdom does not implement scrolling; the route-navigation manager invokes
// window.scrollTo after pathname changes. Keep that behavior observable without
// emitting "Not implemented" noise from every SPA navigation test.
if (typeof window !== 'undefined') {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
}
