import { createContext, useContext, useEffect, useState, type Dispatch, type SetStateAction } from 'react';

export const DraftCounter = createContext<Dispatch<SetStateAction<number>> | null>(null);

export function useUnsavedDraft(dirty: boolean) {
  const countDraft = useContext(DraftCounter);
  useEffect(() => {
    if (!dirty || !countDraft) return;
    countDraft((count) => count + 1);
    return () => countDraft((count) => count - 1);
  }, [dirty, countDraft]);
}

// A draft and its compare-and-swap token must change together. A refetch
// updates the displayed server value but cannot silently rebase an edit.
export function useSettingDraft(current: string | boolean, token: unknown) {
  const [edit, setEdit] = useState<{ draft: string | boolean; expected: unknown } | null>(null);
  useUnsavedDraft(edit !== null);
  const expected = edit ? edit.expected : token;
  return {
    draft: edit ? edit.draft : current,
    expected,
    setDraft: (draft: string | boolean) => setEdit(
      draft === current && expected === token ? null : { draft, expected },
    ),
    resetDraft: () => setEdit(null),
  };
}
