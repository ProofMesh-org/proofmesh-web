/* Metro pager shared by every long list (Engine `paginateItems`).
 *
 * Renders `<nav class="pager">` as a sibling *after* the list container (and after
 * the TableScroll rail/hint), which is exactly how the Engine inserted it, so the
 * stylesheet's sibling rules apply. `sizes` may include 'all' (任务列表的“全部”).
 */

import { useCallback, useEffect, useMemo, useState, isValidElement, type ReactNode } from 'react';
import { clamp } from '@/core/format';
import { TableScroll } from './TableScroll';

export type PageSize = number | 'all';

export interface PagerOptions {
  defaultSize?: PageSize;
  sizes?: PageSize[];
}

/** Pagination state machine; page is clamped as the dataset shrinks. */
export function usePager(total: number, { defaultSize = 15, sizes = [15, 30, 50] }: PagerOptions = {}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(defaultSize);
  const safeSizes = useMemo<PageSize[]>(() => (sizes.length ? sizes : [defaultSize]), [sizes, defaultSize]);
  const numericSizes = useMemo(
    () => safeSizes.filter((size): size is number => typeof size === 'number'),
    [safeSizes],
  );
  const smallest = numericSizes.length ? Math.min(...numericSizes) : total;
  const totalPages = pageSize === 'all' ? 1 : Math.max(1, Math.ceil(total / pageSize));
  const current = pageSize === 'all' ? 1 : clamp(page, 1, totalPages);
  const start = pageSize === 'all' ? 0 : (current - 1) * pageSize;
  const visible = total > smallest;

  useEffect(() => {
    if (page !== current) setPage(current);
  }, [page, current]);

  const changeSize = useCallback(
    (nextSize: PageSize) => {
      if (nextSize === 'all') {
        setPageSize('all');
        setPage(1);
        return;
      }
      const firstVisible = start;
      setPageSize(nextSize);
      setPage(firstVisible ? Math.floor(firstVisible / nextSize) + 1 : 1);
    },
    [start],
  );

  const reset = useCallback(() => setPage(1), []);

  return { page: current, pageSize, totalPages, start, visible, setPage, changeSize, reset, sizes: safeSizes };
}

export function slicePage<T>(items: T[], pager: { start: number; pageSize: PageSize }): T[] {
  return pager.pageSize === 'all'
    ? items.slice(pager.start)
    : items.slice(pager.start, pager.start + pager.pageSize);
}

export interface PagerProps extends PagerOptions {
  total: number;
  page: number;
  pageSize: PageSize;
  totalPages: number;
  visible: boolean;
  onPage: (page: number) => void;
  onSize: (size: PageSize) => void;
}

export function Pager({ total, page, pageSize, totalPages, visible, onPage, onSize, sizes = [15, 30, 50] }: PagerProps) {
  if (!visible) return null;
  const fallbackSize = sizes.find((size): size is number => typeof size === 'number') ?? 15;
  return (
    <nav className="pager" aria-label="列表分页">
      <span className="pager-info">
        第 {page} / {totalPages} 页 · 共 {total} 项
      </span>
      <div className="pager-controls">
        <button type="button" onClick={() => onPage(1)} disabled={page <= 1}>
          首页
        </button>
        <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1}>
          上一页
        </button>
        <button type="button" onClick={() => onPage(page + 1)} disabled={page >= totalPages}>
          下一页
        </button>
        <button type="button" onClick={() => onPage(totalPages)} disabled={page >= totalPages}>
          末页
        </button>
        <label className="pager-size">
          每页{' '}
          <select
            aria-label="每页显示条数"
            value={String(pageSize)}
            onChange={(event) => {
              const value = event.target.value;
              const parsed = Number(value);
              onSize(value === 'all' ? 'all' : Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackSize);
            }}
          >
            {sizes.map((size) => (
              <option key={String(size)} value={String(size)}>
                {size === 'all' ? '全部' : `${size} 条/页`}
              </option>
            ))}
          </select>
        </label>
      </div>
    </nav>
  );
}

/** 列定义：纯标签，或带对齐/实体名称语义的列。 */
export interface ColumnSpec {
  label: string;
  /** `end` = 数值列右对齐（样式在 app.css 的 `.table-wrap .num`）。 */
  align?: 'start' | 'end';
  /** 具体实体名称（用户/模型/节点 ID）；手机端可截断并点击查看全名。 */
  entity?: boolean;
}

export type DataTableColumn = string | ColumnSpec;

function cellLabel(cell: ReactNode): string | null {
  if (typeof cell === 'string' || typeof cell === 'number') return String(cell);
  if (isValidElement(cell)) {
    const props = cell.props as { id?: unknown; 'data-entity'?: unknown };
    if (typeof props.id === 'string' && props.id) return props.id;
    if (typeof props['data-entity'] === 'string' && props['data-entity']) {
      return props['data-entity'];
    }
  }
  return null;
}

export interface DataTableProps {
  /** Container id — keeps DOM ids the stylesheet references (`#queue`, `#live-members`, ...). */
  id?: string;
  className?: string;
  /** Class applied to the inner <table> (e.g. `queue-table`, `runs-table`). */
  tableClassName?: string;
  columns: DataTableColumn[];
  rows: ReactNode[][];
  empty?: ReactNode;
  pageSize?: PageSize;
  sizes?: PageSize[];
  /** Changing this resets to page 1 (search / filter changes). */
  resetKey?: unknown;
  /** Keep every cell on one line (tables scroll horizontally instead). */
  nowrap?: boolean;
}

export function DataTable({
  id,
  className,
  tableClassName,
  columns,
  rows,
  empty = '暂无记录',
  pageSize = 15,
  sizes = [15, 30, 50],
  resetKey,
  nowrap = false,
}: DataTableProps) {
  const pager = usePager(rows.length, { defaultSize: pageSize, sizes });
  const [openName, setOpenName] = useState<string | null>(null);
  useEffect(() => {
    pager.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);
  useEffect(() => {
    if (!openName) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenName(null);
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [openName]);
  const visible = slicePage(rows, pager);
  const specs = columns.map((column) => (typeof column === 'string' ? { label: column } : column));
  const alignClass = (index: number) => (specs[index]?.align === 'end' ? 'num' : undefined);
  const pinFirst = specs[0]?.entity === true;
  const wrapperClass = [className, pinFirst ? 'table-pin-first' : ''].filter(Boolean).join(' ');
  return (
    <>
      <TableScroll id={id} className={wrapperClass || undefined} nowrap={nowrap}>
        {rows.length === 0 ? (
          typeof empty === 'string' ? <p className="note">{empty}</p> : empty
        ) : (
          <table className={tableClassName}>
            <thead>
              <tr>
                {specs.map((spec, index) => (
                  <th key={`${spec.label}-${index}`} scope="col" className={alignClass(index)}>
                    {spec.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => {
                    const label = specs[cellIndex]?.entity ? cellLabel(cell) : null;
                    return (
                      <td key={cellIndex} className={alignClass(cellIndex)}>
                        {label ? (
                          <span
                            role="button"
                            tabIndex={0}
                            aria-haspopup="dialog"
                            className="entity-cell"
                            title={label}
                            aria-label={`${label}；点击查看全名`}
                            onClick={() => setOpenName(label)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                setOpenName(label);
                              }
                            }}
                          >
                            {cell}
                          </span>
                        ) : (
                          cell
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </TableScroll>
      <Pager
        total={rows.length}
        page={pager.page}
        pageSize={pager.pageSize}
        totalPages={pager.totalPages}
        visible={pager.visible && rows.length > 0}
        onPage={pager.setPage}
        onSize={pager.changeSize}
        sizes={sizes}
      />
      {openName ? (
        <div
          className="name-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="完整名称"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpenName(null);
          }}
        >
          <div className="name-sheet-card">
            <strong className="name-sheet-value">{openName}</strong>
            <div className="name-sheet-actions">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(openName).catch(() => undefined);
                }}
              >
                复制
              </button>
              <button type="button" onClick={() => setOpenName(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
