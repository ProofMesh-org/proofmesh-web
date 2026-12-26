/* Shared role predicates used across pages and features. */

const VERIFIER_ONLY_ROLES = new Set(['verifier', 'trusted_verifier', 'draft_verifier']);

/** True when a member holds exclusively verifier-family roles (no prover/planner/admin). */
export function isVerifierOnlyRoles(roles: readonly string[]): boolean {
  return roles.length > 0 && roles.every((role) => VERIFIER_ONLY_ROLES.has(role));
}
