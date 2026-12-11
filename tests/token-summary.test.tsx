import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { TokenSummary } from '../src/features/live/TokenSummary';

const tokens = {
  self_reported_input: 1_800_000,
  self_reported_output: 604_000,
  self_reported_exploration: 124_000,
  self_reported_total: 2_600_000,
};

describe('TokenSummary', () => {
  it('renders four label/value rows with the stable ids', () => {
    const { container } = render(<TokenSummary tokens={tokens} />);
    expect(container.querySelectorAll('.token-metrics .token-metric')).toHaveLength(4);
    expect(container.querySelector('#input-tokens')?.textContent).toBe('1.8M');
    expect(container.querySelector('#output-tokens')?.textContent).toBe('604K');
    expect(container.querySelector('#exploration-tokens')?.textContent).toBe('124K');
    expect(container.querySelector('#reported-tokens-total')?.textContent).toBe('2.6M');
    expect(container.querySelector('.token-scope')?.textContent).toContain('探索事件用量');
  });

  it('keeps placeholders when tokens have not loaded', () => {
    const { container } = render(<TokenSummary tokens={null} />);
    expect(container.querySelector('#input-tokens')?.textContent).toBe('—');
    expect(container.querySelector('#output-tokens')?.textContent).toBe('—');
    expect(container.querySelector('#exploration-tokens')?.textContent).toBe('0');
  });
});
