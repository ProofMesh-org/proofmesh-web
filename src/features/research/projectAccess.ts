import { isVerifierOnlyRoles } from '@/core/roles';
import type { SessionAccess, SessionValue } from '@/core/session';

export function researchReaderKey(session: SessionValue): string {
  return JSON.stringify([
    session.authEpoch, session.connected, session.memberId,
    session.bootstrap.github_bound, session.bootstrap.github_username,
    [...session.roles].sort(),
  ]);
}

// Role checks only. Public project reads do not establish membership.
// The Host rechecks project membership and dispatch policy on every write.
export function canUseMemberControls(
  session: Pick<SessionAccess, 'connected' | 'memberId'> & {
    rolesReady?: boolean;
    verifierOnly?: boolean;
    roles?: readonly string[];
  },
): boolean {
  const verifierOnly = session.verifierOnly ?? (Array.isArray(session.roles) && isVerifierOnlyRoles(session.roles));
  return session.connected && session.rolesReady !== false && typeof session.memberId === 'string'
    && Boolean(session.memberId.trim()) && !verifierOnly;
}

export function canPlanProject(session: SessionAccess): boolean {
  return canUseMemberControls(session) && session.isPlanner;
}

export function canCreateProject(session: SessionValue): boolean {
  return canPlanProject(session) && (session.isAdmin || session.health?.planner_can_create_tasks !== false);
}

export function canReviewDelivery(session: SessionAccess, authorId: string): boolean {
  return canPlanProject(session) && Boolean(authorId) && session.memberId !== authorId;
}

// pm-domain/projects.rs uses a different syntax for resource IDs and members.
export function validProjectResourceId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) && !id.includes('..');
}

export function parseProjectMembers(raw: string, ownerId: string | null): {
  members: string[];
  error: string | null;
} {
  const members = [...new Set(raw.split(/[\s,，;；]+/).filter((id) => id && id !== ownerId))];
  const invalid = members.findIndex((id) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(id));
  if (invalid !== -1) {
    return {
      members,
      error: '第 ' + (invalid + 1) + ' 个协作成员 ID 格式无效（已排除所有者和重复项）。请用 1–32 个英文字母、数字、点、下划线或短横线，以字母或数字开头。',
    };
  }
  if (members.length > 128) return { members, error: '除所有者外，最多可添加 128 个不同的成员 ID。' };
  return { members, error: null };
}
