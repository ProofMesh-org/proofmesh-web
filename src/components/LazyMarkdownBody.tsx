import { Suspense, lazy } from 'react';

const MarkdownBody = lazy(() =>
  import('./MarkdownPreview').then((module) => ({ default: module.MarkdownBody })),
);

export function LazyMarkdownBody({
  source,
  className,
}: {
  source: string | null | undefined;
  className?: string;
}) {
  if (!source || !source.trim()) return null;
  return (
    <Suspense
      fallback={
        <div className={className} data-markdown-body style={{ whiteSpace: 'pre-wrap' }}>
          {source}
        </div>
      }
    >
      <MarkdownBody source={source} className={className} />
    </Suspense>
  );
}
