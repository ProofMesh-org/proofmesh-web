import { useEffect, useState } from 'react';
import { ApiError } from '@/api/client';
import { useQuery, type UseQueryOptions } from '@/core/hooks';
import { useSession } from '@/core/session';
import { useResearchAccessLoss } from './researchDrafts';
import { useForgetResearchLists } from './researchLists';

export function useResearchDetail<T>(options: UseQueryOptions<T | null>, scope?: 'work' | 'delivery') {
  const query = useQuery<T | null>(options);
  const { error, data, mutate } = query;
  const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
  useResearchAccessLoss(denied, scope);
  useForgetResearchLists(denied && !scope);
  // Suppress denied data synchronously, then evict it so a subsequent 503
  // cannot resurrect it. Temporary failures retain same-reader editors.
  useEffect(() => {
    if (denied && data) mutate(null);
  }, [denied, data, mutate]);
  return { ...query, data: denied ? null : data };
}

export function useResearchIdentity() {
  const session = useSession();
  const [returning, setReturning] = useState(false);
  useEffect(() => {
    if (!session.connected) return;
    const onVisible = () => { if (!document.hidden) setReturning(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [session.connected]);
  useEffect(() => {
    if (!session.healthLoading) setReturning(false);
  }, [session.healthLoading, returning]);
  return {
    unverified: session.connected && (session.healthLoading || Boolean(session.healthError)),
    conceal: Boolean(session.healthError) || (returning && session.healthLoading),
  };
}
