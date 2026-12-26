import { createContext, useContext, useEffect, type Dispatch, type SetStateAction } from 'react';

export const DraftCounter = createContext<Dispatch<SetStateAction<number>> | null>(null);

export function useUnsavedDraft(dirty: boolean) {
  const countDraft = useContext(DraftCounter);
  useEffect(() => {
    if (!dirty || !countDraft) return;
    countDraft((count) => count + 1);
    return () => countDraft((count) => count - 1);
  }, [dirty, countDraft]);
}
