import { ApiError } from '@/api/client';
import { reads } from '@/api/endpoints';
import { useQuery } from '@/core/hooks';
import { isSimplifiedAuth, useSession } from '@/core/session';

export function useJoinPolicy() {
  const { client, authEpoch, bootstrapReady, bootstrap } = useSession();
  const simplified = isSimplifiedAuth(bootstrap);
  const enabled = bootstrapReady && bootstrap.github_enabled && !simplified;
  const { data, error, loading, refresh } = useQuery({
    key: enabled ? `join-policy:${authEpoch}` : null,
    fetcher: (signal) => reads.joinPolicy(client, signal),
  });
  const hasPolicy = enabled && typeof data?.open_registration === 'boolean';
  /* Older Hosts without GET /api/github/join respond 404/405: treat that as
   * legacy-unsupported so unbound users still see InviteJoinForm, while real
   * transient failures (5xx/network) surface an explicit retry error. */
  const legacyUnsupported =
    error instanceof ApiError && (error.status === 404 || error.status === 405);
  const failed = enabled && Boolean(error) && !legacyUnsupported && data === null;
  return {
    ready: !enabled || data !== null || Boolean(error),
    simplified,
    supported: hasPolicy,
    open: simplified ? bootstrap.open_registration === true : hasPolicy && data?.open_registration === true,
    failed,
    loading: enabled && loading,
    error: failed ? error : null,
    retry: refresh,
  };
}
