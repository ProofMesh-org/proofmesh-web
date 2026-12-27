import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const BASELINE_HEADERS = [
  'X-Content-Type-Options',
  'X-Frame-Options',
  'Referrer-Policy',
  'Strict-Transport-Security',
  'Content-Security-Policy',
];

function extractInnermostBlocks(config: string): string[] {
  const normalized = config
    .split(/\r?\n/)
    .map((line) => line.replace(/^#\s?/, ''))
    .join('\n');
  const blocks: string[] = [];
  const stack: { start: number; hasChild: boolean }[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    if (normalized[i] === '{') {
      if (stack.length > 0) stack[stack.length - 1].hasChild = true;
      stack.push({ start: i + 1, hasChild: false });
    } else if (normalized[i] === '}' && stack.length > 0) {
      const top = stack.pop()!;
      if (!top.hasChild) {
        blocks.push(normalized.slice(top.start, i));
      }
    }
  }
  return blocks;
}

describe('deploy CSP', () => {
  it('allows GitHub avatar images in every HTML policy', () => {
    const config = readFileSync('deploy/nginx.conf.example', 'utf8');
    const policies = config
      .split(/\r?\n/)
      .filter((line) => line.includes('Content-Security-Policy'));

    expect(policies).toHaveLength(9);
    for (const policy of policies) {
      const images = policy.match(/\bimg-src\s+([^;"]+)/)?.[1].trim().split(/\s+/);
      expect(images).toEqual(["'self'", 'data:', 'https://github.com', 'https://avatars.githubusercontent.com']);
    }
  });

  it('repeats all 5 baseline hardening headers in every block that sets Cache-Control or Allow', () => {
    const config = readFileSync('deploy/nginx.conf.example', 'utf8');
    const blocks = extractInnermostBlocks(config).filter((body) =>
      /add_header\s+(?:Cache-Control|Allow)\b/.test(body),
    );

    expect(blocks.length).toBeGreaterThanOrEqual(8);
    for (const body of blocks) {
      for (const header of BASELINE_HEADERS) {
        expect(body, `expected block to repeat ${header} alongside Cache-Control/Allow:\n${body}`).toContain(
          `add_header ${header} `,
        );
      }
    }
  });
});
