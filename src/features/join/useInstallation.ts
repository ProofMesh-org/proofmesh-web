import { useState } from 'react';
import { hasMcpCapability } from '@/api/config';
import { reads } from '@/api/endpoints';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { installation } from '@/core/install';

/** A legacy Host may publish its installer only through the runtime manifest.
 * Reuse bootstrap where possible and never probe the retired bundle endpoint. */
export function useInstallation() {
  const { bootstrap, bootstrapReady, authEpoch, client, refreshBootstrap, verifierOnly } = useSessionAccess();
  const [retrying, setRetrying] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const initial = installation(bootstrap, bootstrapReady);
  const probe = initial.needsRuntime && !verifierOnly && !retrying;
  const runtime = useQuery({
    key: probe ? `installation:${authEpoch}:${attempt}:${initial.scripts}` : null,
    fetcher: (signal) => reads.runtime({ get: (path, options) => client.get(path, { ...options, signal, noCache: true }) }),
  });
  const current = probe ? installation(bootstrap, bootstrapReady, runtime.data) : initial;
  const loading = !bootstrapReady || retrying || (probe && runtime.loading);
  const retry = async () => {
    if (loading) return;
    setRetrying(true);
    try {
      await refreshBootstrap();
    } catch {
      // The existing problem stays visible if even the bootstrap fallback fails.
    } finally {
      setAttempt((value) => value + 1);
      setRetrying(false);
    }
  };
  return {
    ...current,
    loading,
    retry,
    supportsAssistant: hasMcpCapability(bootstrap),
    canInstallVerifier: !loading && current.canInstallVerifier,
    problem: loading ? '正在读取站点接入条件…' : current.problem,
  };
}
