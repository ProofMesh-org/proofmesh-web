import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TrustHint } from '../src/components/TrustHint';

describe('TrustHint', () => {
  it('shows the sharing hint after clicking 待验 · 自用', () => {
    render(<TrustHint />);
    const button = screen.getByRole('button', { name: '待验 · 自用' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('tooltip')).toHaveTextContent('如需共享算力请联系管理员');
  });

  it('closes the bubble on Escape', () => {
    render(<TrustHint />);
    fireEvent.click(screen.getByRole('button', { name: '待验 · 自用' }));
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
