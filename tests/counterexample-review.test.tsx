import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '../src/components/ui';
import { SessionProvider } from '../src/core/session';
import { CounterexampleModal } from '../src/features/workbench/NodeModals';
import { mockHost } from './helpers';

afterEach(() => vi.unstubAllGlobals());

function review(id: number, status = 'OPEN', open = true, handlers = { onClose: vi.fn(), onSaved: vi.fn() }) {
  return (
    <SessionProvider>
      <ToastProvider>
        <CounterexampleModal
          open={open}
          taskId="test"
          node={{ node_id: 'node', parent_node_id: null, statement: 'example', status, depends_on: [] }}
          evidence={{
            failure_id: id, disposition: 'PENDING', instance: 'example',
            lhs_lower_bound: '2', rhs_upper_bound: '1', reproduction: 'fixture',
          }}
          {...handlers}
        />
      </ToastProvider>
    </SessionProvider>
  );
}

it('preserves an immediate dismissal from the moment the review dialog receives focus', async () => {
  const path = '/api/tasks/test/nodes/node/review-count-counterexample';
  const { calls } = mockHost({
    '/api/web/bootstrap': { body: { github_enabled: false } },
    [`POST ${path}`]: { body: {} },
  });
  // The modal focuses the note as it opens. Act before any later passive reset.
  let initialDecision: string | undefined;
  const choose = (event: FocusEvent) => {
    if (!(event.target instanceof HTMLTextAreaElement) || event.target.id !== 'wb-ce-note') return;
    const dialog = within(screen.getByRole('dialog'));
    const verdict = dialog.getByLabelText<HTMLSelectElement>(/裁决结论/);
    initialDecision = verdict.value;
    fireEvent.change(verdict, { target: { value: 'dismiss' } });
    fireEvent.change(dialog.getByLabelText(/复核说明/), { target: { value: 'checked' } });
  };
  document.addEventListener('focusin', choose, { once: true });
  const handlers = { onClose: vi.fn(), onSaved: vi.fn() };
  try {
    render(review(692, 'OPEN', true, handlers));
  } finally {
    document.removeEventListener('focusin', choose);
  }
  expect(initialDecision).toBe('confirm');
  expect(screen.getByLabelText(/裁决结论/)).toHaveValue('dismiss');
  expect(screen.getByLabelText(/复核说明/)).toHaveValue('checked');
  fireEvent.click(screen.getByRole('button', { name: '驳回反例' }));
  expect(await screen.findByText('已驳回反例 #692')).toBeVisible();
  expect(handlers.onSaved).toHaveBeenCalledTimes(1);
  expect(handlers.onClose).toHaveBeenCalledTimes(1);
  expect(calls.filter(call => call.method === 'POST')).toEqual([
    { method: 'POST', path, body: { failure_id: 692, decision: 'dismiss', review_note: 'checked' } },
  ]);
});

it.each([692, 693])('refreshes after a late success without closing the reopened review #%i', async (id) => {
  const { fetchMock } = mockHost({ '/api/web/bootstrap': { body: { github_enabled: false } } });
  const handlers = { onClose: vi.fn(), onSaved: vi.fn() };
  const { rerender } = render(review(692, 'OPEN', true, handlers));
  fireEvent.change(screen.getByLabelText(/裁决结论/), { target: { value: 'dismiss' } });
  fireEvent.change(screen.getByLabelText(/复核说明/), { target: { value: 'first' } });
  let finish!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: '驳回反例' }));
  expect(screen.getByRole('button', { name: '提交中…' })).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText(/复核说明/), { key: 'Escape' });
  expect(handlers.onClose).toHaveBeenCalledTimes(1);
  rerender(review(692, 'OPEN', false, handlers));
  rerender(review(id, 'OPEN', true, handlers));
  fireEvent.change(screen.getByLabelText(/复核说明/), { target: { value: 'new draft' } });

  await act(async () => finish(Response.json({ failure_id: 692, disposition: 'DISMISSED' })));
  expect(handlers.onSaved).toHaveBeenCalledTimes(1);
  expect(handlers.onClose).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText(/复核说明/)).toHaveValue('new draft');
});

it('keeps the current draft only for the same evidence and honors locked node states', () => {
  mockHost({ '/api/web/bootstrap': { body: { github_enabled: false } } });
  const { rerender } = render(review(1));
  const decision = () => screen.getByLabelText(/裁决结论/);
  const note = () => screen.getByLabelText(/复核说明/);
  expect(decision()).toHaveValue('confirm');
  fireEvent.change(decision(), { target: { value: 'dismiss' } });
  fireEvent.change(note(), { target: { value: 'draft' } });
  rerender(review(1));
  expect(decision()).toHaveValue('dismiss');
  expect(note()).toHaveValue('draft');
  rerender(review(2));
  expect(decision()).toHaveValue('confirm');
  expect(note()).toHaveValue('');
  for (const status of ['VERIFYING', 'VERIFIED']) {
    rerender(review(2, status));
    expect(decision()).toHaveValue('dismiss');
    expect(screen.queryByRole('button', { name: '确认反例并停派' })).toBeNull();
  }
  fireEvent.change(note(), { target: { value: 'not submitted' } });
  rerender(review(2, 'VERIFIED', false));
  rerender(review(2, 'VERIFIED'));
  expect(note()).toHaveValue('');
});
