import { readFileSync } from 'node:fs';
import { act, within } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const html = readFileSync('index.html', 'utf8');

// Exercise the real entry and React root without starting a router or session.
vi.mock('react-dom/client', { spy: true });
vi.mock('../src/App', () => ({ default: () => null }));
vi.mock('../src/core/chunkRecovery', () => ({ installChunkLoadRecovery() {} }));
vi.mock('../src/core/session', () => ({ seedDevToken() {} }));

describe('first-load recovery', () => {
  it('offers a static exit before the application or any scripts run', () => {
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.querySelectorAll('#root')).toHaveLength(1);
    expect(page.getElementById('root')?.outerHTML).toBe('<div id="root"></div>');
    const fallback = page.querySelector('#root + main#pm-startup')!;
    expect(fallback.querySelector('h1')?.textContent).toMatch(/加载/);
    expect(fallback.querySelector('noscript')?.textContent).toMatch(/启用 JavaScript/);
    expect(page.querySelector('meta[http-equiv="refresh" i], script:not([src])')).toBeNull();
    expect(fallback.querySelector('script, form, [onclick]')).toBeNull();
    const links = fallback.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('%BASE_URL%');
    expect(links[0].relList.contains('noreferrer')).toBe(true);
  });

  it('keeps the link through an empty first render and removes it when the editor mounts', async () => {
    const page = new DOMParser().parseFromString(html, 'text/html');
    const shell = document.body.appendChild(document.createElement('div'));
    shell.append(...page.querySelectorAll('#root, #pm-startup'));
    const link = within(shell).getByRole('link', { name: /首页/ });
    await act(async () => { await import('../src/main'); });
    const app = vi.mocked(createRoot).mock.results[0].value;
    try {
      expect(shell.querySelector('#root')).toBeEmptyDOMElement();
      expect(link).toBeInTheDocument();
      await act(async () => app.render(<main><textarea aria-label="草稿" /></main>));
      expect(within(shell).getByRole('textbox')).toBeInTheDocument();
      expect(within(shell).queryByRole('link')).toBeNull();
      expect(shell.querySelector('noscript')).toBeNull();
      expect(shell.querySelectorAll('main')).toHaveLength(1);
    } finally {
      await act(async () => app.unmount());
      shell.remove();
    }
  });
});
