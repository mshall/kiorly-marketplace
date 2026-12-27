/**
 * Latency statistics for the performance-budget specs (growth-performance.int.spec.ts).
 * A single window of ~60 samples has a p95 equal to its 3rd slowest request, so ONE scheduler or autovacuum stall on a shared runner fails a budget that the code meets.
 * Stabilised measurement: discard warm-up requests, take several independent rounds, judge the MEDIAN of the round p95s. A real regression moves every round; one noisy round does not.
 * The budget itself is never changed by this helper.
 */
export const percentile = (xs: number[], p: number): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]!; };

export const medianOfRoundP95s = (rounds: number[][]): number => { const p = rounds.map((r) => percentile(r, 0.95)).sort((a, b) => a - b); return p[Math.floor(p.length / 2)]!; };

export async function measureRounds(run: (i: number) => Promise<number>, o: { warmup?: number; rounds?: number; perRound?: number } = {}): Promise<number[][]> {
  const { warmup = 5, rounds = 3, perRound = 30 } = o; let i = 0;
  for (let w = 0; w < warmup; w++) await run(i++);
  const out: number[][] = [];
  for (let r = 0; r < rounds; r++) { const ms: number[] = []; for (let k = 0; k < perRound; k++) ms.push(await run(i++)); out.push(ms); }
  return out;
}
