/* Link to the standalone `/welcome` guide, opening in a new tab so in-memory
 * form state on the current page is preserved. */

import { withBase } from '@/core/base';

export function WelcomeLink({ banner = false }: { banner?: boolean }) {
  return (
    <a
      className={banner ? 'welcome-banner-link' : 'welcome-help'}
      href={withBase('/welcome')}
      target="_blank"
      rel="noreferrer"
      title="在新标签页打开新手指南，保留当前页面"
      aria-label={banner ? undefined : '帮助：新手指南'}
    >
      {banner ? '查看新手指南' : '帮助'} <span aria-hidden="true">↗</span>
    </a>
  );
}
