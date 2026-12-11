import { describe, expect, it } from 'vitest';
import { MEMBER_ID_ERROR, isValidMemberId } from '../src/features/join/memberId';

describe('成员 ID 校验（与后端 1–32 ASCII 对齐）', () => {
  it('accepts short ASCII ids and the 32-char boundary', () => {
    expect(isValidMemberId('bob')).toBe(true);
    expect(isValidMemberId('alice_01')).toBe(true);
    expect(isValidMemberId('a'.repeat(32))).toBe(true);
  });

  it('rejects over-long, non-ASCII and leading-symbol ids', () => {
    expect(isValidMemberId('a'.repeat(33))).toBe(false);
    expect(isValidMemberId('成员')).toBe(false);
    expect(isValidMemberId('_bob')).toBe(false);
    expect(isValidMemberId('bob!')).toBe(false);
    expect(isValidMemberId('')).toBe(false);
  });

  it('points at the format in the error message', () => {
    expect(MEMBER_ID_ERROR).toContain('1–32');
  });
});
