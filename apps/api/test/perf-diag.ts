import { monitorEventLoopDelay, PerformanceObserver, performance, constants } from 'node:perf_hooks';
import { loadavg, cpus } from 'node:os';

/**
 * DIAGNOSTIC ONLY (never an assertion, never a budget). Says WHERE the time goes when a sequential public request is slow, so one CI run names the cause of the intermittent
 * `public.campaign.resolve` p95 failures (about 100 ms in 2 of ~30 requests while the median is 2.7 ms).
 *
 * For every measured request it records, on one clock (performance.now):
 *   - the request's total time (same hrtime measurement the spec already uses, the returned number is that total),
 *   - the time spent inside the patched collaborators (flag guard, raw SQL: the rate limiter and its opportunistic sweep),
 *   - event-loop lag events (a 2 ms timer that drifts when the loop is blocked: GC, sync CPU, the in-process fake peers) and the loop-delay histogram per round,
 *   - V8 garbage collections (kind, duration, start),
 *   - Postgres counters per round: checkpoints, WAL bytes, other active sessions (the CI job runs two jest processes against ONE Postgres).
 * A slow request is then attributed to the segment that covers it. Everything is wrapped so a diagnostic fault can never fail or change the test: the measured value is unchanged.
 */
export interface DiagPatch { name: string; target: unknown; method: string }
export type PgSnap = Record<string, number>;
interface Req { i: number; start: number; end: number; total: number; segs: Record<string, number> }
interface Ev { t: number; dur: number; kind: string }
const KIND: Record<number, string> = { [constants.NODE_PERFORMANCE_GC_MAJOR]: 'major', [constants.NODE_PERFORMANCE_GC_MINOR]: 'minor', [constants.NODE_PERFORMANCE_GC_INCREMENTAL]: 'incr', [constants.NODE_PERFORMANCE_GC_WEAKCB]: 'weakcb' };
const f1 = (x: number) => x.toFixed(1);

export class PerfDiag {
  private reqs: Req[] = []; private gcs: Ev[] = []; private lags: Ev[] = []; private bg: Ev[] = []; private snaps: Array<{ at: number; round: number; s: PgSnap }> = [];
  private cur?: Req; private restore: Array<() => void> = []; private obs?: PerformanceObserver; private tick?: NodeJS.Timeout; private hist = monitorEventLoopDelay({ resolution: 1 });
  private roundHist: Array<{ round: number; p99: number; max: number; mean: number }> = []; private errors: string[] = []; private paused = false; private t0 = performance.now();
  constructor(private readonly label: string, private readonly o: { warmup?: number; perRound?: number; pgSnap?: () => Promise<PgSnap> } = {}) {}

  /** Patch collaborators (timing only; the original is always called and its result returned) and start the observers. */
  start(patches: DiagPatch[]) {
    try {
      for (const p of patches) this.patch(p);
      this.obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) { const d = (e as unknown as { detail?: { kind?: number }; kind?: number }); this.gcs.push({ t: e.startTime, dur: e.duration, kind: KIND[d.detail?.kind ?? d.kind ?? -1] ?? 'gc' }); } });
      this.obs.observe({ entryTypes: ['gc'] });
      let last = performance.now();
      this.tick = setInterval(() => { const n = performance.now(); const drift = n - last - 2; if (drift > 15) this.lags.push({ t: n - drift, dur: drift, kind: 'loop-lag' }); last = n; }, 2); this.tick.unref();
      this.hist.enable();
    } catch (e) { this.errors.push(`start: ${(e as Error).message}`); }
    return this;
  }

  private patch(p: DiagPatch) {
    const t = p.target as Record<string, unknown> | undefined; const orig = t?.[p.method] as ((...a: unknown[]) => unknown) | undefined;
    if (!t || typeof orig !== 'function') { this.errors.push(`patch ${p.name}: no ${p.method}`); return; }
    const had = Object.prototype.hasOwnProperty.call(t, p.method); const self = this;
    const wrapped = function (this: unknown, ...a: unknown[]) {
      const s = performance.now(); const req = self.cur; const r = orig.apply(this, a);
      const done = () => { const d = performance.now() - s; if (req && self.cur === req) req.segs[p.name] = (req.segs[p.name] ?? 0) + d; else if (!self.paused) self.bg.push({ t: s, dur: d, kind: p.name }); };
      if (r && typeof (r as Promise<unknown>).then === 'function') return (r as Promise<unknown>).then((v) => { done(); return v; }, (e) => { done(); throw e; });
      done(); return r;
    };
    try { t[p.method] = wrapped; } catch (e) { this.errors.push(`patch ${p.name}: ${(e as Error).message}`); return; }
    if (t[p.method] !== wrapped) { this.errors.push(`patch ${p.name}: not applied (proxy)`); return; }
    this.restore.push(() => { try { if (had) t[p.method] = orig; else delete t[p.method]; } catch { /* nothing to restore */ } });
  }

  private round(i: number) { const w = this.o.warmup ?? 5, n = this.o.perRound ?? 30; return i < w ? -1 : Math.floor((i - w) / n); }

  /** Same measurement as the spec's `time()` (hrtime around the call); the returned number is that total. */
  async timed(i: number, fn: () => Promise<unknown>): Promise<number> {
    const w = this.o.warmup ?? 5, n = this.o.perRound ?? 30;
    if (i >= w && (i - w) % n === 0) await this.boundary(this.round(i));
    const req: Req = { i, start: performance.now(), end: 0, total: 0, segs: {} }; this.cur = req;
    const t = process.hrtime.bigint();
    try { await fn(); } finally { req.total = Number(process.hrtime.bigint() - t) / 1e6; req.end = performance.now(); this.cur = undefined; this.reqs.push(req); }
    return req.total;
  }

  /** Outside every measured request: close the previous round's histogram, take a Postgres snapshot. */
  private async boundary(round: number) {
    try {
      if (round > 0 || this.roundHist.length) { const h = this.hist; this.roundHist.push({ round: round - 1, p99: h.percentile(99) / 1e6, max: h.max / 1e6, mean: h.mean / 1e6 }); }
      this.hist.reset();
      if (this.o.pgSnap) { this.paused = true; try { this.snaps.push({ at: performance.now(), round, s: await this.o.pgSnap() }); } finally { this.paused = false; } }
    } catch (e) { this.errors.push(`boundary: ${(e as Error).message}`); }
  }

  /** Stop, restore the patched methods and print the report through `out` (one short block; never throws). */
  async finish(out: (l: string) => void) {
    try {
      await this.boundary(this.round((this.o.warmup ?? 5) + (this.o.perRound ?? 30) * Math.ceil(Math.max(0, this.reqs.length - (this.o.warmup ?? 5)) / (this.o.perRound ?? 30))));
      this.tick && clearInterval(this.tick); this.obs?.disconnect(); this.hist.disable(); for (const r of this.restore.reverse()) r();
      const L = this.label; const slowAt = 20; const slow = this.reqs.filter((r) => r.total >= slowAt).sort((a, b) => b.total - a.total).slice(0, 12);
      out(`DIAG ${L} env cpus=${cpus().length} load1=${loadavg()[0]!.toFixed(1)} node=${process.version} heapUsedMB=${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} rssMB=${(process.memoryUsage().rss / 1048576).toFixed(0)} requests=${this.reqs.length} slow>=${slowAt}ms=${this.reqs.filter((r) => r.total >= slowAt).length} gc=${this.gcs.length} (major=${this.gcs.filter((g) => g.kind === 'major').length}) gc_total_ms=${f1(this.gcs.reduce((s, g) => s + g.dur, 0))} loop_lags>15ms=${this.lags.length}`);
      for (const r of this.roundHist) out(`DIAG ${L} round${r.round + 1} loop_delay mean=${f1(r.mean)}ms p99=${f1(r.p99)}ms max=${f1(r.max)}ms`);
      for (let k = 1; k < this.snaps.length; k++) { const a = this.snaps[k - 1]!, b = this.snaps[k]!; const d = Object.keys(b.s).map((x) => `${x}=${a.s[x] === undefined ? '?' : (x.startsWith('other_') ? `${a.s[x]}->${b.s[x]}` : f1((b.s[x] ?? 0) - a.s[x]!))}`).join(' '); out(`DIAG ${L} pg round${a.round + 1} (delta) ${d}`); }
      for (const r of slow) {
        const ov = (evs: Ev[]) => evs.filter((e) => e.t < r.end && e.t + e.dur > r.start);
        const g = ov(this.gcs), l = ov(this.lags), b = ov(this.bg); const segSum = Object.values(r.segs).reduce((s, x) => s + x, 0);
        out(`DIAG ${L} slow #${r.i} round=${this.round(r.i) + 1} at=${f1(r.start - this.t0)}ms total=${f1(r.total)}ms ${Object.entries(r.segs).map(([k, v]) => `${k}=${f1(v)}ms`).join(' ')} other(findFirst+http+supertest)=${f1(Math.max(0, r.total - segSum))}ms gc_overlap=${g.length ? `${g.length}x total=${f1(g.reduce((a, e) => a + e.dur, 0))}ms max=${f1(Math.max(...g.map((e) => e.dur)))}ms majors=${g.filter((e) => e.kind === 'major').length}` : 'none'} loop_lag_overlap=${l.map((e) => `${f1(e.dur)}ms`).join(',') || 'none'} bg_sql_overlap=${b.map((e) => `${e.kind}:${f1(e.dur)}ms`).join(',') || 'none'}`);
      }
      if (!slow.length) out(`DIAG ${L} no request reached ${slowAt}ms in this run (nothing to attribute)`);
      for (const e of this.errors) out(`DIAG ${L} diagnostic-note: ${e}`);
    } catch (e) { try { out(`DIAG ${this.label} diagnostic-error: ${(e as Error).message}`); } catch { /* never fail the test */ } }
  }
}
