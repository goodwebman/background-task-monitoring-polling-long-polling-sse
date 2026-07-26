/**
 * Перцентиль методом ближайшего ранга.
 *
 * Для latency среднее бесполезно: один залипший запрос перекашивает его так, что
 * по цифре нельзя сказать вообще ничего. p50 и p95 честнее.
 */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));

  return sorted[index] ?? null;
}
