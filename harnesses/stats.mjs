/**
 * Shared latency percentile and summary statistics helpers (zero dependencies).
 */

/**
 * Computes a linear-interpolated percentile (0..100) from a numeric array.
 *
 * @param {ReadonlyArray<number>} samples
 * @param {number} p
 * @returns {number}
 */
export function percentile(samples, p) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error("Cannot compute percentile of empty sample set");
  }
  const sorted = [...samples].sort((a, b) => a - b);
  if (sorted.length === 1) return Number(sorted[0].toFixed(2));
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const weight = rank - lo;
  const value = sorted[lo] * (1 - weight) + sorted[hi] * weight;
  return Number(value.toFixed(2));
}

/**
 * Summarizes latency samples in milliseconds with p50, p95, p99, min, max, and mean.
 *
 * @param {ReadonlyArray<number>} samplesMs
 */
export function summarizeSamples(samplesMs) {
  const valid = samplesMs.filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (valid.length === 0) {
    return {
      count: 0,
      minMs: null,
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
      maxMs: null,
      meanMs: null,
    };
  }
  const sum = valid.reduce((acc, v) => acc + v, 0);
  return {
    count: valid.length,
    minMs: Number(Math.min(...valid).toFixed(2)),
    p50Ms: percentile(valid, 50),
    p95Ms: percentile(valid, 95),
    p99Ms: percentile(valid, 99),
    maxMs: Number(Math.max(...valid).toFixed(2)),
    meanMs: Number((sum / valid.length).toFixed(2)),
  };
}
