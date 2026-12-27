import { percentile, medianOfRoundP95s, measureRounds } from '../test/perf-stats';

/** Regression for the growth-performance flake (public.campaign.resolve p95 106-231 ms vs 80 ms budget on a noisy shared runner, green on rerun): the measurement is stabilised, the budget is not. */
describe('perf-stats', () => {
  it('percentile matches the spec convention (floor(n*p), clamped to the last element)', () => {
    const xs = Array.from({ length: 60 }, (_, i) => i + 1);
    expect(percentile(xs, 0.95)).toBe(58); expect(percentile(xs, 0.5)).toBe(31); expect(percentile([7], 0.95)).toBe(7);
  });

  it('one noisy round does not fail the budget, a regression in every round does', () => {
    const quiet = Array.from({ length: 30 }, () => 5);
    const noisy = [...Array.from({ length: 27 }, () => 5), 231, 220, 106];
    expect(medianOfRoundP95s([quiet, noisy, quiet])).toBe(5);
    expect(medianOfRoundP95s([noisy, noisy, quiet])).toBeGreaterThan(80);
    const regressed = Array.from({ length: 30 }, () => 120);
    expect(medianOfRoundP95s([regressed, regressed, regressed])).toBe(120);
  });

  it('measureRounds discards warm-up samples and returns rounds x perRound samples', async () => {
    const calls: number[] = []; let n = 0;
    const rounds = await measureRounds(async () => { calls.push(n); return n++ < 5 ? 1000 : 1; }, { warmup: 5, rounds: 3, perRound: 30 });
    expect(calls.length).toBe(95); expect(rounds.length).toBe(3); expect(rounds.every((r) => r.length === 30)).toBe(true);
    expect(Math.max(...rounds.flat())).toBe(1);
  });
});
