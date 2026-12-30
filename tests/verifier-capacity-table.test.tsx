import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { VerifierCapacityTable } from '../src/components/VerifierCapacityTable';

function cells(tier: string) {
  const row = screen.getByRole('rowheader', { name: tier }).closest('tr')!;
  return within(row).getAllByRole('cell').map((cell) => cell.textContent);
}

describe('verifier capacity by tier', () => {
  it('preserves legacy numbers and clears obsolete warnings on refresh', () => {
    const { rerender } = render(<VerifierCapacityTable capacity={{
      L1: { workers: 0, free_slots: 0, queued: 0 },
      L2: { reported: true, workers: 0, free_slots: 3, queued: 5, queue_reported: false },
    }} />);
    expect(cells('L1')).toEqual(['0', '0', '0']);
    expect(cells('L2')).toEqual(['0', '3', '—']);
    expect(screen.getByRole('rowheader', { name: 'L2' }).closest('tr')).not.toHaveAttribute('data-idle');
    expect(screen.getByText(/可能含估算/)).toBeVisible();
    expect(screen.getByRole('cell', { name: '—' })).toHaveAccessibleDescription('排队数未上报');
    expect(screen.getByText(/旧版数据未区分零值和未上报/)).toBeVisible();
    expect(screen.getByText(/未提供该档位的排队数/)).toBeVisible();

    rerender(<VerifierCapacityTable capacity={{
      L1: { reported: true, workers: 2, free_slots: 0, free_slots_reported: true, queued: 0, queue_reported: true },
    }} />);
    expect(cells('L1')).toEqual(['2', '0', '0']);
    expect(screen.queryByText(/旧版数据|未提供该档位的排队数|可能含估算/)).toBeNull();
  });

  it('distinguishes confirmed zeroes from unconfirmed slots and absent capacity', () => {
    const zero = { reported: true, partial: false, workers: 1, free_slots: 0, queued: 0, queue_reported: true };
    render(<VerifierCapacityTable capacity={{
      L1: { ...zero, workers: 0, free_slots_reported: true },
      L2: { ...zero, free_slots_reported: false },
      AXIOMS: { ...zero, free_slots_reported: false, free_slots: 3 },
      BUILD_L1: { ...zero, reported: false, queued: 5 },
    }} />);
    expect(cells('L1')).toEqual(['0', '0', '0']);
    expect(cells('L2')).toEqual(['1', '待确认', '0']);
    expect(cells('AXIOMS')).toEqual(['1', '参考 3', '0']);
    expect(cells('BUILD_L1')).toEqual(['未上报', '5']);
    expect(screen.getByRole('rowheader', { name: 'BUILD_L1' }).closest('tr')).not.toHaveAttribute('data-idle');
  });

  it('qualifies partial counts independently of queues and never adds shared slots', () => {
    const sample = { reported: true, partial: true, queue_reported: true, queued: 5 };
    const { container, rerender } = render(<VerifierCapacityTable capacity={{
      L1: { ...sample, workers: 2, free_slots: 6, free_slots_reported: false },
      L2: { ...sample, workers: 0, free_slots: 0 },
      AXIOMS: { ...sample, partial: false, workers: 1, free_slots: 7 },
      BUILD_L1: { ...sample, reported: false, workers: 0, free_slots: 0 },
    }} />);
    expect(cells('L1')).toEqual(['部分 2', '部分 6', '5']);
    expect(cells('L2')).toEqual(['待确认', '待确认', '5']);
    expect(cells('AXIOMS')).toEqual(['1', '7', '5']);
    expect(cells('BUILD_L1')).toEqual(['部分统计，未上报', '5']);
    expect(screen.getByText(/可能共用槽位，请勿相加/)).toHaveTextContent('部分统计');
    expect(screen.getByRole('table')).toHaveAccessibleDescription(/部分统计/);
    expect(screen.getAllByRole('row')).toHaveLength(5);
    expect(container).not.toHaveTextContent(/\b13\b/);

    rerender(<VerifierCapacityTable capacity={{
      L1: { ...sample, partial: false, workers: 2, free_slots: 6, free_slots_reported: true },
    }} />);
    expect(cells('L1')).toEqual(['2', '6', '5']);
    expect(screen.queryByText(/部分统计/)).toBeNull();
  });

  it('refreshes partial counts and queues independently through an empty and a legacy snapshot', () => {
    // Host #1384, large_pool_10k_partial_sample_no_summary (the queue zero is a placeholder).
    const sample = {
      reported: true, partial: true, workers: 6, free_slots: 6, free_slots_reported: false,
      queue_reported: false, queued: 0,
    };
    const { rerender } = render(<VerifierCapacityTable capacity={{
      L1: sample,
      L2: { ...sample, reported: false, workers: 0, free_slots: 0 },
    }} />);
    expect(cells('L1')).toEqual(['部分 6', '部分 6', '—']);
    expect(cells('L2')).toEqual(['部分统计，未上报', '—']);
    expect(screen.getByText(/部分统计仅供参考/)).toHaveTextContent('未提供该档位的排队数');

    rerender(<VerifierCapacityTable capacity={{ L1: { ...sample, queue_reported: true } }} />);
    expect(cells('L1')).toEqual(['部分 6', '部分 6', '0']);
    expect(screen.getByText(/部分统计仅供参考/)).not.toHaveTextContent('未提供该档位的排队数');

    rerender(<VerifierCapacityTable capacity={{}} />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText(/部分统计|请勿相加/)).toBeNull();

    rerender(<VerifierCapacityTable capacity={{ L1: { workers: 0, free_slots: 0, queued: 0 } }} />);
    expect(cells('L1')).toEqual(['0', '0', '0']);
    expect(screen.getByText(/旧版数据/)).not.toHaveTextContent('部分统计');
  });

  it('keeps unconfirmed zeros visible without implying an idle tier or a measured queue', () => {
    render(<VerifierCapacityTable capacity={{
      L1: { reported: true, workers: 0, free_slots: 0, free_slots_reported: false, queued: 0 },
      L2: { reported: true, workers: 0, free_slots: 0, free_slots_reported: true, queued: 0, queue_reported: true },
    }} />);
    expect(cells('L1')).toEqual(['0', '待确认', '—']);
    expect(cells('L2')).toEqual(['0', '0', '0']);
    expect(screen.getByRole('rowheader', { name: 'L1' }).closest('tr')).not.toHaveAttribute('data-idle');
    expect(screen.getByRole('rowheader', { name: 'L2' }).closest('tr')).toHaveAttribute('data-idle', 'true');
  });

  it('keeps a wide table reachable by keyboard and associates its own caption and hints', () => {
    render(<VerifierCapacityTable caption="各验证能力容量" capacity={{
      CERTIFICATE: { workers: 123456, free_slots: 1234567, queued: 12345678 },
    }} />);
    const region = screen.getByRole('region', { name: /各验证能力容量/ });
    expect(region).toHaveAttribute('tabindex', '0');
    const table = within(region).getByRole('table', { name: '各验证能力容量' });
    expect(table).toHaveAccessibleDescription(/可能共用槽位/);
    expect(cells('CERTIFICATE')).toEqual(['123,456', '1,234,567', '12,345,678']);
  });

  it('keeps confirmed slots when the worker count is a compatibility zero', () => {
    render(<VerifierCapacityTable capacity={{
      L1: { reported: true, workers: 0, free_slots_reported: true, free_slots: 42, queue_reported: false },
      L2: { reported: true, workers: 0, free_slots_reported: false, free_slots: 3, queue_reported: false },
    }} />);
    expect(cells('L1')).toEqual(['待确认', '42', '—']);
    expect(cells('L2')).toEqual(['待确认', '参考 3', '—']);
    for (const header of screen.getAllByRole('rowheader')) {
      expect(header.closest('tr')).not.toHaveAttribute('data-idle');
    }
  });

  it('does not interpret malformed confirmation flags as legacy reports', () => {
    const counts = { workers: 1, free_slots: 0, queued: 2 };
    render(<VerifierCapacityTable capacity={{
      L1: { ...counts, reported: 'false' as never, queue_reported: true },
      L2: { ...counts, reported: true, free_slots_reported: null as never, queue_reported: 0 as never },
      AXIOMS: { ...counts, reported: true, partial: 'true' as never },
    }} />);
    expect(cells('L1')).toEqual(['未上报', '2']);
    expect(cells('L2')).toEqual(['1', '未上报', '—']);
    expect(cells('AXIOMS')).toEqual(['未上报', '2']);
    expect(screen.queryByText(/旧版数据/)).toBeNull();
  });

  it('isolates malformed rows and rejects invalid counters without hiding valid tiers', () => {
    const { rerender } = render(<VerifierCapacityTable capacity={{
      L1: { reported: true, workers: 2, free_slots: 1, queued: 0 },
      L2: null as never,
      AXIOMS: { reported: true, workers: -1, free_slots: 1.4, queued: Number.MAX_SAFE_INTEGER + 1 },
    }} />);
    expect(cells('L1')).toEqual(['2', '1', '0']);
    expect(cells('L2')).toEqual(['未上报', '—']);
    expect(cells('AXIOMS')).toEqual(['未上报', '未上报', '未上报']);

    rerender(<VerifierCapacityTable capacity={[{ workers: 2, free_slots: 1 }] as never} />);
    expect(screen.queryByRole('table')).toBeNull();
  });
});
