import { describe, expect, it } from 'vitest';
import { previewQuota, toDraft } from '../src/features/admin/leaseQuota';

describe('active lease quota experiment', () => {
  it.each([
    // score, coefficient, base, cap, before cap, final
    [100, 0.02, 6, 20, 8, 8],
    [800, 0.02, 4, 20, 20, 20],
    [1000, 0, 30, 20, 30, 20],
    [100, 0.29, 4, 100, 33, 33],
    [99.99, 0.02, 4, 20, 5, 5],
    [1_000_000, 0.000001, 4, 20, 5, 5],
  ])('floors %s × %s, adds %s and caps at %s', (score, coefficient, base, cap, beforeCap, limit) => {
    const draft = toDraft({ coefficient, base, cap });
    expect(previewQuota(draft, String(score)).result).toMatchObject({ uncapped: BigInt(beforeCap), limit });
  });

  it('keeps the uncapped count exact beyond Number.MAX_SAFE_INTEGER', () => {
    const draft = toDraft({ coefficient: 1_000_000, base: 1, cap: 1_000_000 });
    expect(previewQuota(draft, '1000000000000').result).toMatchObject({
      uncapped: 1_000_000_000_000_000_001n, limit: 1_000_000,
    });
  });
});
