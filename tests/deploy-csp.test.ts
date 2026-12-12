import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('deploy CSP', () => {
  it('allows GitHub avatar images in every HTML policy', () => {
    const config = readFileSync('deploy/nginx.conf.example', 'utf8');
    const policies = config
      .split(/\r?\n/)
      .filter((line) => line.includes('Content-Security-Policy'));

    expect(policies.length).toBeGreaterThanOrEqual(1);
    for (const policy of policies) {
      expect(policy).toContain('img-src');
      expect(policy).toContain("'self'");
      expect(policy).toContain('https://github.com');
      expect(policy).toContain('https://avatars.githubusercontent.com');
    }
  });
});
