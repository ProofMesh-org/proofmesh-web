import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('deploy CSP', () => {
  it('allows GitHub avatar images in every HTML policy', () => {
    const config = readFileSync('deploy/nginx.conf.example', 'utf8');
    const policies = config
      .split(/\r?\n/)
      .filter((line) => line.includes('Content-Security-Policy'));

    expect(policies).toHaveLength(4);
    for (const policy of policies) {
      const images = policy.match(/\bimg-src\s+([^;"]+)/)?.[1].trim().split(/\s+/);
      expect(images).toEqual(["'self'", 'data:', 'https://github.com', 'https://avatars.githubusercontent.com']);
    }
  });
});
