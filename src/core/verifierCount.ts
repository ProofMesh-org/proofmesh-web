/** Missing or invalid verifier counters are unknown. A reported zero is meaningful. */
export function countOrUnknown(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? Math.max(0, value) : undefined;
}
