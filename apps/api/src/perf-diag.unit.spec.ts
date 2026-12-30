import { PerfDiag } from '../test/perf-diag';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Spin on the same clock PerfDiag measures with (performance.now), so a 40 ms spin can never measure below 40 ms.
const busy = (ms: number) => { const t = performance.now(); while (performance.now() - t < ms) { /* block the loop on purpose */ } };

/** The growth-performance diagnostics must never change what the test measures or leave a patched method behind. */
describe('perf-diag (diagnostic only)', () => {
  it('returns the request total, attributes a blocked loop to "other", restores patched methods and never throws', async () => {
    const flags = { assertEnabled: async () => { await sleep(1); } }; const orig = flags.assertEnabled;
    const lines: string[] = []; const d = new PerfDiag('t', { warmup: 1, perRound: 3, pgSnap: async () => ({ ckpt_timed: 1, other_active: 2 }) }).start([{ name: 'flags', target: flags, method: 'assertEnabled' }, { name: 'missing', target: {}, method: 'nope' }]);
    expect(flags.assertEnabled).not.toBe(orig);
    const totals: number[] = [];
    for (let i = 0; i < 7; i++) totals.push(await d.timed(i, async () => { await flags.assertEnabled(); if (i === 4) busy(40); }));
    await d.finish((l) => lines.push(l));
    expect(totals[4]!).toBeGreaterThanOrEqual(40); expect(totals[0]!).toBeLessThan(40);
    expect(flags.assertEnabled).toBe(orig);
    const text = lines.join('\n');
    expect(text).toMatch(/DIAG t env /); expect(text).toMatch(/slow #4 .*flags=/); expect(text).toMatch(/diagnostic-note: patch missing/); expect(text).not.toMatch(/diagnostic-error/);
  });

  it('a rejecting request still records its total and rethrows', async () => {
    const d = new PerfDiag('r').start([]);
    await expect(d.timed(0, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    const lines: string[] = []; await d.finish((l) => lines.push(l)); expect(lines.join('\n')).toMatch(/requests=1 /);
  });
});
