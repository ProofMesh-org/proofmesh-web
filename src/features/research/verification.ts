export type VerificationStatus = 'unverified' | 'verified';

export function verificationLabel(status: string): string {
  // The v4 Host emits only 'unverified' or 'verified' (T08 C-008).
  if (status === 'unverified') return '未获可信确认';
  if (status === 'verified') return '可信验证通过';
  return status || '验证状态未知';
}
