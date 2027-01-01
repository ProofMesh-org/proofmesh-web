import { useDeferredValue, useEffect, useState } from 'react';

/**
 * Shared filter state for large-tree `<select>` pickers (`DraftVerifyTab`, `NotesTab`).
 *
 * - The filter box is only shown when `nodeCount > maxVisible`.
 * - If a large tree (`> maxVisible`) shrinks to `<= maxVisible` after pruning or
 *   replanning, `effectiveNeedle` immediately drops to `''` on that render so a
 *   hidden filter input never strands the `<select>` on a stale keyword, and the
 *   stored `nodeFilter` resets cleanly.
 * - Callers depend solely on `effectiveNeedle` (derived from `useDeferredValue`)
 *   rather than raw `nodeFilter`, avoiding synchronous full-tree sweeps per keystroke.
 */
export function useCappedNodeFilter(nodeCount: number, maxVisible: number): {
  nodeFilter: string;
  setNodeFilter: (next: string) => void;
  effectiveNeedle: string;
  showFilterInput: boolean;
} {
  const [nodeFilter, setNodeFilter] = useState('');
  const deferredFilter = useDeferredValue(nodeFilter);
  const showFilterInput = nodeCount > maxVisible;

  useEffect(() => {
    if (!showFilterInput && nodeFilter !== '') {
      setNodeFilter('');
    }
  }, [showFilterInput, nodeFilter]);

  const effectiveNeedle = showFilterInput ? deferredFilter.trim().toLowerCase() : '';
  return { nodeFilter, setNodeFilter, effectiveNeedle, showFilterInput };
}
