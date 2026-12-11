/* 可展开的动态流（最近成果、验证记录共用）。
 *
 * 默认只渲染前 3 条；「展开更多」显示前 10 条，再点「收起」回到 3 条。展开按钮
 * 沿用 .section-link 的 Metro 链接外观（样式在 app.css），与「任务进度」的折叠
 * 语义保持一致；空列表渲染统一的空状态。
 */

import { useState, type ReactNode } from 'react';

export interface ExpandableFeedProps<T> {
  /** 列表容器 id（保持 #completions / #live-runs 等 DOM 契约）。 */
  id?: string;
  items: T[];
  render: (item: T, index: number) => ReactNode;
  empty?: ReactNode;
  collapsedCount?: number;
  expandedCount?: number;
  className?: string;
}

export function ExpandableFeed<T>({
  id,
  items,
  render,
  empty = '暂无记录',
  collapsedCount = 3,
  expandedCount = 10,
  className,
}: ExpandableFeedProps<T>) {
  const [expanded, setExpanded] = useState(false);
  const visible = items.slice(0, expanded ? expandedCount : collapsedCount);
  const expandable = items.length > collapsedCount;
  return (
    <>
      <div id={id} className={className}>
        {items.length === 0 ? empty : visible.map((item, index) => render(item, index))}
      </div>
      {expandable ? (
        <button
          type="button"
          className="section-link feed-more"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : '展开更多'}
        </button>
      ) : null}
    </>
  );
}
