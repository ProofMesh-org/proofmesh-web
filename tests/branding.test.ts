import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('global brand icons', () => {
  it('links to nonempty icon assets', () => {
    const html = readFileSync('index.html', 'utf8');
    const page = new DOMParser().parseFromString(html, 'text/html');
    const icons = page.querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="apple-touch-icon"]');
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      const { pathname } = new URL(icon.href, document.baseURI);
      expect(statSync(`public${pathname}`).size).toBeGreaterThan(0);
    }
  });
});
