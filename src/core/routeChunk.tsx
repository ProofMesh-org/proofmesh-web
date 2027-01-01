import { useEffect, useState, type ComponentType } from 'react';

export function canPrefetchCode(): boolean {
  const { connection } = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  return navigator.onLine !== false && !connection?.saveData &&
    connection?.effectiveType !== '2g' && connection?.effectiveType !== 'slow-2g';
}

/**
 * An independently loaded route should paint as soon as its module resolves.
 * Using a blocking Suspense retry here can otherwise pin a fast navigation to
 * the previous fallback for several frames. Keep the route error boundary
 * upstream and share just the code (never account data) with intent prefetch.
 */
export function routeChunk<Props extends object = object>(
  load: () => Promise<ComponentType<Props>>,
  Fallback: ComponentType,
) {
  let resolved: ComponentType<Props> | undefined;
  let loading: Promise<ComponentType<Props>> | undefined;

  function preload() {
    return loading ??= load().then(
      (Page) => {
        resolved = Page;
        return Page;
      },
      (reason: unknown) => {
        // A speculative load on a weak connection must not poison a later visit.
        loading = undefined;
        throw reason;
      },
    );
  }

  function RoutePage(props: Props) {
    const [Page, setPage] = useState(() => resolved);
    const [failure, setFailure] = useState<{ reason: unknown } | null>(null);
    useEffect(() => {
      if (Page) return;
      let active = true;
      preload().then(
        (Loaded) => { if (active) setPage(() => Loaded); },
        (reason: unknown) => { if (active) setFailure({ reason }); },
      );
      return () => { active = false; };
    }, [Page]);
    if (failure) throw failure.reason;
    return Page ? <Page {...props} /> : <Fallback />;
  }

  return Object.assign(RoutePage, { preload });
}
