/* Shared conic-gradient helper for the donut/role pies. */

const CHART_COLORS = ['var(--chart-one)', 'var(--chart-two)', 'var(--chart-three)', 'var(--chart-four)'];

export function pieBackground(counts: number[]): string {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!total) return 'none';
  let sum = 0;
  const slices: string[] = [];
  counts.forEach((count, index) => {
    const start = (sum / total) * 100;
    sum += count;
    slices.push(`${CHART_COLORS[index]} ${start}% ${(sum / total) * 100}%`);
  });
  return `conic-gradient(${slices.join(', ')})`;
}
