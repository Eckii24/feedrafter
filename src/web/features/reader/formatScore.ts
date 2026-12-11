const scoreFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function formatScore(value: number): string {
  return scoreFormatter.format(value);
}
