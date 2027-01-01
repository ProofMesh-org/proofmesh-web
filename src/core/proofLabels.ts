/* Shared Chinese display metadata for proof node statuses, difficulties and failure classes. */

export type ProofBadgeTone = 'flesh' | 'skin' | 'pit' | 'muted';

const NODE_STATUS_META: Record<string, { label: string; tone: ProofBadgeTone }> = {
  OPEN: { label: '待认领', tone: 'flesh' },
  LEASED: { label: '证明中', tone: 'flesh' },
  STAGED: { label: '等待首证', tone: 'muted' },
  VERIFYING: { label: '核验中', tone: 'muted' },
  VERIFIED: { label: '已验证', tone: 'skin' },
  DECOMPOSED: { label: '已拆解', tone: 'skin' },
  NEEDS_REPLAN: { label: '待重规划', tone: 'pit' },
  PRUNED: { label: '已剪枝', tone: 'muted' },
};

/** Known statuses map to the avocado palette; unknown statuses render neutrally. */
export function nodeStatusMeta(status?: string | null): { label: string; tone: ProofBadgeTone } {
  const key = status || 'UNKNOWN';
  return NODE_STATUS_META[key] ?? { label: key === 'UNKNOWN' ? '未知状态' : '其他状态', tone: 'muted' };
}

const DIFFICULTY_LABELS: Record<string, string> = {
  hard: '困难攻坚',
  normal: '常规证明',
  chore: '机械展开',
};

export function difficultyLabel(difficulty?: string | null): string {
  if (!difficulty) return '—';
  return DIFFICULTY_LABELS[difficulty] ?? difficulty;
}

const FAILURE_CLASS_LABELS: Record<string, string> = {
  GOAL_MISMATCH: '目标不匹配',
  TYPE_MISMATCH: '类型不匹配',
  SYNTAX_ERROR: '语法错误',
  UNKNOWN_IDENTIFIER: '未知标识符',
  TIMEOUT: '验证超时',
  TACTIC_FAILED: '策略失败',
  PROOF_REJECTED: '证明未通过',
  ENV_FAULT: '验证环境异常',
  RESOURCE_LIMIT: '资源超限',
  TRANSPORT: '验证服务通信异常',
};

export function failureClassLabel(code?: string | null): string {
  if (!code) return '未知失败';
  return FAILURE_CLASS_LABELS[code] ?? code;
}
