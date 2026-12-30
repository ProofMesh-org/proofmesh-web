import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';

export interface SubTab<T extends string> {
  id: T;
  label: ReactNode;
  count?: number;
}

export interface SubTabsProps<T extends string> {
  tabs: Array<SubTab<T>>;
  value: T;
  onChange: (id: T, replace?: boolean) => void;
  /** Accessible name of the tablist. */
  label: string;
  /** Pass the same prefix to `subTabPanelProps` to link tabs and panels (sets aria-controls). */
  idPrefix?: string;
  /** Optional non-blocking warm-up when a pointer or keyboard focus reaches a tab. */
  onPrefetch?: (id: T) => void;
}

const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
const panelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

/** Props for the panel controlled by tab `id` of a `<SubTabs idPrefix={idPrefix}>`. */
export function subTabPanelProps(idPrefix: string, id: string) {
  return { role: 'tabpanel' as const, id: panelId(idPrefix, id), 'aria-labelledby': tabId(idPrefix, id) };
}

/** Capsule secondary tabs with roving tabIndex and arrow / Home / End navigation. */
export function SubTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  idPrefix,
  onPrefetch,
}: SubTabsProps<T>) {
  const generated = useId();
  const prefix = idPrefix ?? generated;
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === value),
  );
  const containerRef = useSlidingIndicator<HTMLDivElement>(value);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (tabs.length === 0) return;
    const current = buttons.current.findIndex((button) => button === document.activeElement);
    const from = current === -1 ? selectedIndex : current;
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (from + 1) % tabs.length;
        break;
      case 'ArrowLeft':
        next = (from - 1 + tabs.length) % tabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    buttons.current[next]?.focus();
    if (tabs[next].id !== value) onChange(tabs[next].id, true);
  };

  return (
    <div ref={containerRef} className="subtabs sliding-tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      <span className="sliding-indicator" aria-hidden="true" />
      {tabs.map((tab, index) => {
        const selected = index === selectedIndex;
        return (
          <button
            key={tab.id}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="tab"
            id={tabId(prefix, tab.id)}
            aria-selected={selected}
            aria-controls={idPrefix ? panelId(idPrefix, tab.id) : undefined}
            tabIndex={selected ? 0 : -1}
            className="subtab"
            data-empty={!selected && tab.count === 0 ? 'true' : undefined}
            onPointerEnter={() => onPrefetch?.(tab.id)}
            onFocus={() => onPrefetch?.(tab.id)}
            onClick={() => {
              if (!selected) onChange(tab.id);
            }}
          >
            <span>{tab.label}</span>
            {tab.count !== undefined ? <span className="subtab-count">{tab.count.toLocaleString('zh-CN')}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
