import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { reads } from '@/api/endpoints';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';

type Visit = { scope: string; id: string };
const Recent = createContext<{ id: string | null; remember: (id: string) => void } | null>(null);

// Keep one identifier in this router's memory only. A new tab, reload, sign-out,
// permission loss or change of member must never expose the previous link.
export function RecentTaskProvider({ children }: { children: ReactNode }) {
  const session = useSessionAccess();
  const scope = session.memberId && session.rolesReady && session.connected && !session.verifierOnly &&
    !session.healthFailed && session.canOpenWorkbench && session.bootstrap.task_tree_pages
    ? JSON.stringify([session.authEpoch, session.memberId, session.isPlanner, session.isAdmin])
    : null;
  const [visit, setVisit] = useState<Visit | null>(null);
  useEffect(() => {
    setVisit((current) => current?.scope === scope ? current : null);
  }, [scope]);
  const remember = useCallback((id: string) => {
    if (scope && id) setVisit({ scope, id });
  }, [scope]);
  const id = visit?.scope === scope ? visit.id : null;
  return <Recent.Provider value={{ id, remember }}>{children}</Recent.Provider>;
}

export function useRememberTask(id: string | undefined) {
  const remember = useContext(Recent)?.remember;
  useEffect(() => {
    if (id) remember?.(id);
  }, [id, remember]);
}

export function useResumeTask() {
  const id = useContext(Recent)?.id;
  const { client, authEpoch, memberId } = useSessionAccess();
  // Verify the target from a lightweight, uncached overview before offering it.
  // Older Hosts without this projection get the directory link, not a full proof read.
  const check = useQuery({
    key: id ? JSON.stringify(['resume', id, authEpoch, memberId]) : null,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      if (!id) return false;
      const overview = await reads.taskTree(client, id, signal);
      return overview?.task_id === id && !!overview.root && !!overview.counts && overview.status !== 'ARCHIVED';
    },
  });
  return id && check.data && !check.error ? '/workbench/' + encodeURIComponent(id) : null;
}
