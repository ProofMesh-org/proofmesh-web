export type VerificationStatus = 'unverified' | 'verified';

export function verificationLabel(status: string): string {
  // The v4 Host emits only 'unverified' or 'verified' (T08 C-008).
  if (status === 'unverified') return '未获可信确认';
  if (status === 'verified') return '可信验证通过';
  return status || '验证状态未知';
}

export function evidenceLabel(level: string): string {
  switch (level) {
    case 'numerical': return '数值证据';
    case 'observation': return '观察记录';
    case 'formal': return '形式化证据';
    default: return level;
  }
}

export function researchKindLabel(kind: string): string {
  switch (kind) {
    case 'hypothesis_probe': return '假设探针';
    case 'probe_report': return '探针报告';
    case 'work': return '实验工单';
    case 'report': return '交付报告';
    case 'barrier_note': return '障碍笔记';
    default: return kind;
  }
}
