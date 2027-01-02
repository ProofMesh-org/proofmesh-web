import { useId, useMemo, useRef, useState } from 'react';
import { useCappedNodeFilter } from './nodeSelectFilter';

interface NodeOption {
  value: string;
  label: string;
  disabled?: boolean;
  priority?: number;
  status?: string;
}

interface NodePickerProps {
  options: readonly NodeOption[];
  value: string;
  onChange: (value: string) => void;
  'aria-label': string;
  id?: string;
  className?: string;
  disabled?: boolean;
  placeholder?: string;
}

const NATIVE_LIMIT = 100;
const PAGE_SIZE = 50;

/** The caller owns the target. Filtering and paging never change it. */
export function NodePicker({
  options, value, onChange, 'aria-label': label, id, className = 'select', disabled, placeholder,
}: NodePickerProps) {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const select = useRef<HTMLSelectElement>(null);
  const [page, setPage] = useState(0);
  const current = useMemo(() => options.find((item) => item.value === value), [options, value]);
  const { nodeFilter: search, setNodeFilter: setSearch, effectiveNeedle: needle, showFilterInput: large } =
    useCappedNodeFilter(options.length + (current ? 0 : 1), NATIVE_LIMIT);
  const query = search.trim();
  const { matches, exact, empty } = useMemo(() => {
    const exact = large && query ? options.find((item) => item.value === query) : undefined;
    const matches = large ? options.filter((item) =>
      item.value && item !== exact && (!needle || item.value.toLowerCase().includes(needle) ||
        item.label.toLowerCase().includes(needle) || item.status?.toLowerCase().includes(needle)),
    ) : [];
    if (matches.length > PAGE_SIZE) matches.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    if (exact) matches.unshift(exact);
    return { matches, exact, empty: large ? options.find((item) => !item.value) : undefined };
  }, [large, options, query, needle]);

  const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1);
  const index = Math.min(page, lastPage);
  const start = index * PAGE_SIZE;
  const visible = large ? matches.slice(start, start + PAGE_SIZE) : options;
  const updateSearch = (text: string) => {
    setSearch(text);
    setPage(0);
  };
  const option = (item: NodeOption) => (
    <option key={item.value} value={item.value} disabled={item.disabled}>{item.label}</option>
  );

  // Keep the natural order inside a page so repeated arrow keys advance normally.
  const field = (
    <select
      id={selectId}
      ref={select}
      className={className}
      aria-label={label}
      aria-describedby={large ? `${selectId}-status` : undefined}
      disabled={disabled}
      value={value}
      onChange={(event) => {
        const selected = event.currentTarget.selectedOptions[0];
        if (!disabled && selected && !selected.disabled) onChange(selected.value);
      }}
    >
      {!current && <option disabled value={value}>{placeholder ?? (value || '请选择节点')}</option>}
      {empty && option(empty)}
      {large && current && current !== empty && !visible.includes(current) && option(current)}
      {visible.map(option)}
    </select>
  );

  return (
    <div className="stack" data-gap="sm">
      {large && (
        <>
          <input
            className="input"
            type="search"
            placeholder="按节点 ID、状态或认领人搜索"
            aria-label={`搜索${label}`}
            aria-controls={selectId}
            aria-describedby={`${selectId}-help ${selectId}-status`}
            disabled={disabled}
            value={search}
            onChange={(event) => updateSearch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (disabled || event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' && search) {
                event.preventDefault();
                event.stopPropagation();
                updateSearch('');
              } else if (event.key === 'Enter' || event.key === 'ArrowDown') {
                event.preventDefault();
                if (event.key === 'Enter' && exact && !exact.disabled && exact !== current) {
                  onChange(exact.value);
                }
                select.current?.focus();
              }
            }}
          />
          <span className="hint" id={`${selectId}-help`}>输入完整 ID 后按回车选择，或按 ↓ 转到列表。</span>
        </>
      )}
      {field}
      {large && (
        <div className="cluster" role="group" aria-label={`${label}分页`}>
          <span className="hint" id={`${selectId}-status`} role="status">
            {matches.length ? `第 ${start + 1}–${start + visible.length} 项，共 ${matches.length} 项` : '没有匹配的节点'}
            {exact?.disabled ? '，该 ID 暂不可选' : exact && exact === current ? '，已选中该 ID' : null}
          </span>
          {lastPage > 0 && (
            <>
              <button type="button" className="button button-small" aria-controls={selectId}
                disabled={disabled || index === 0} onClick={() => setPage(index - 1)}>上一页</button>
              <button type="button" className="button button-small" aria-controls={selectId}
                disabled={disabled || index === lastPage} onClick={() => setPage(index + 1)}>下一页</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
