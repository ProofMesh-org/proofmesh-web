import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient } from '../src/api/client';
import { SessionProvider, useSession } from '../src/core/session';

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the joined identity when the initial request finishes last', async () => {
  let finish!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => { finish = resolve; });
  const snapshot = (bound: boolean) => Response.json({
    github_enabled: true, github_username: 'tester', github_bound: bound,
  });
  let reads = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/api/web/bootstrap')) return ++reads === 1 ? first : snapshot(true);
    return Response.json({ ok: true, role: 'prover', member_id: 'tester' });
  }));
  function View() {
    const session = useSession();
    return <button onClick={() => void session.refreshBootstrap()}>
      {session.bootstrapReady && session.bootstrap.github_bound ? 'joined' : 'waiting'}
    </button>;
  }
  render(<SessionProvider><View /></SessionProvider>);
  await waitFor(() => expect(reads).toBe(1));
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText('joined');
  await act(async () => finish(snapshot(false)));
  expect(screen.getByRole('button')).toHaveTextContent('joined');
});

it('does not restore the prior ETag after invalidation', async () => {
  const client = new ApiClient(() => '');
  let finish!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => { finish = resolve; });
  const fetcher = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const pending = client.get('/test');
  client.invalidate();
  finish(Response.json({}, { headers: { ETag: 'old' } }));
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await client.get('/test');
  expect(fetcher.mock.calls[1][1].headers['If-None-Match']).toBeUndefined();
});
