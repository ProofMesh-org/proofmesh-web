import type { FeedbackCategory, FeedbackStatus } from '@/api/types';

export const MAX_PLANNER_QUOTA = 1_000_000;

export function validPlannerQuota(value: string | boolean, minimum = 0): boolean {
  return typeof value === 'string' && /^\d+$/.test(value)
    && Number(value) >= minimum && Number(value) <= MAX_PLANNER_QUOTA;
}

export const feedbackCategories: Record<FeedbackCategory, string> = {
  quota_increase: '申请提高出题配额',
  planner_appeal: 'Planner 权限申诉',
  planner_help: '使用求助',
  general: '综合反馈',
};

export const feedbackStatuses: Record<FeedbackStatus, string> = {
  pending: '待处理',
  approved: '已通过',
  rejected: '已驳回',
  resolved: '已回复',
};
