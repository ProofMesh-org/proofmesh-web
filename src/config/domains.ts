/* Domain identifier predicates shared across workbench and admin features. */

/** Matches Goldbach gap task IDs (`L-<alnum>[-<alnum>]*`), mirroring `pm-domain::is_goldbach_gap_id`. */
export function isGoldbachGapId(taskId: string): boolean {
  if (!taskId.startsWith('L-')) return false;
  const rest = taskId.slice(2);
  return rest.length > 0 && rest.split('-').every((segment) => /^[a-z0-9]+$/.test(segment));
}
