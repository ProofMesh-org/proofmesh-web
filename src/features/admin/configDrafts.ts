import { createContext, useContext, useEffect, type Dispatch, type SetStateAction } from 'react';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';

export const DraftCounter = createContext<Dispatch<SetStateAction<number>> | null>(null);

export function useUnsavedDraft(dirty: boolean) {
  useUnsavedDraftGuard(dirty);
  const countDraft = useContext(DraftCounter);
  useEffect(() => {
    if (!dirty || !countDraft) return;
    countDraft((count) => count + 1);
    return () => countDraft((count) => count - 1);
  }, [dirty, countDraft]);
}
