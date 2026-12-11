import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { StatusId } from '../src/components/StatusId';

describe('StatusId', () => {
  it('encodes online with the is-online class and a text status', () => {
    const { container } = render(<StatusId id="alice" online />);
    const node = container.querySelector('.status-id');
    expect(node?.className).toContain('is-online');
    expect(node?.getAttribute('data-status')).toBe('online');
    expect(node?.getAttribute('title')).toBe('alice · 在线');
    expect(node?.getAttribute('aria-label')).toBe('alice（在线）');
  });

  it('encodes offline without the underline class', () => {
    const { container } = render(<StatusId id="worker-03" online={false} />);
    const node = container.querySelector('.status-id');
    expect(node?.className).toContain('is-offline');
    expect(node?.getAttribute('data-status')).toBe('offline');
    expect(node?.getAttribute('title')).toBe('worker-03 · 离线');
  });
});
