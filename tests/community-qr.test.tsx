import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstallCommand } from '../src/components/InstallCommand';
import { CommunityQr } from '../src/features/join/CommunityQr';

afterEach(() => vi.unstubAllGlobals());

describe('community and installation', () => {
  it('shows the complete SVG immediately when motion is reduced', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const observe = vi.fn();
    vi.stubGlobal('IntersectionObserver', class {
      observe = observe;
      disconnect() {}
    });
    const { container } = render(<CommunityQr qqGroup="123" />);
    expect(container.querySelector('.qr-complete svg')).not.toBeNull();
    expect(observe).not.toHaveBeenCalled();
  });

  it('keeps command whitespace intact and distinguishes the command, flag, URL and pipe', () => {
    const command = 'curl  -fsSL https://example.com/install.sh | sh';
    const { container } = render(<InstallCommand command={command} />);
    expect(container.textContent).toBe(command);
    expect(container.querySelector('.tok-command')).toHaveTextContent('curl');
    expect(container.querySelector('.tok-flag')).toHaveTextContent('-fsSL');
    expect(container.querySelector('.tok-url')).toHaveTextContent('https://example.com/install.sh');
    expect(container.querySelector('.tok-pipe')).toHaveTextContent('|');
  });
});
