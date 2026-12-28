import { isNoPaintSamples, shouldRetryNoPaint, MAX_NO_PAINT_RETRIES, killChrome } from "../../scripts/lighthouse-retry.mjs";

// A Lighthouse result reduced to the fields the decision reads (lhr shape).
const lhr = (perf: number | null, lcp: number, fcp: number, runtimeError?: { code: string }) => ({
  runtimeError,
  categories: { performance: { score: perf } },
  audits: { "largest-contentful-paint": { numericValue: lcp }, "first-contentful-paint": { numericValue: fcp } },
});
const five = (mk: () => ReturnType<typeof lhr>) => Array.from({ length: 5 }, mk);

describe("lighthouse no-paint retry policy", () => {
  it("healthy page: not no-paint, never retried", () => {
    const s = five(() => lhr(1, 700, 400));
    expect(isNoPaintSamples(s)).toBe(false);
    expect(shouldRetryNoPaint(s, 0)).toBe(false);
  });

  it("real low score (perf above 0, real LCP and FCP) is never retried", () => {
    const s = five(() => lhr(0.4, 5200, 1900));
    expect(isNoPaintSamples(s)).toBe(false);
    expect(shouldRetryNoPaint(s, 0)).toBe(false);
  });

  it("perf 0 with LCP 0 and FCP 0 in the median is no-paint and retried once", () => {
    const s = [lhr(1, 700, 400), lhr(1, 700, 400), lhr(0, 0, 0), lhr(0, 0, 0), lhr(0, 0, 0)];
    expect(isNoPaintSamples(s)).toBe(true);
    expect(shouldRetryNoPaint(s, 0)).toBe(true);
  });

  it("a null performance score with zero paint metrics counts as no-paint", () => {
    expect(isNoPaintSamples(five(() => lhr(null, 0, 0)))).toBe(true);
  });

  it("second no-paint is not retried again (it stays a failure)", () => {
    const s = five(() => lhr(0, 0, 0));
    expect(MAX_NO_PAINT_RETRIES).toBe(1);
    expect(shouldRetryNoPaint(s, 1)).toBe(false);
  });

  it("runtimeError on the majority of runs is no-paint and retried once", () => {
    const e = { code: "NO_FCP" };
    const s = [lhr(null, 0, 0, e), lhr(null, 0, 0, e), lhr(null, 0, 0, e), lhr(1, 700, 400), lhr(1, 700, 400)];
    expect(isNoPaintSamples(s)).toBe(true);
    expect(shouldRetryNoPaint(s, 0)).toBe(true);
    expect(shouldRetryNoPaint(s, 1)).toBe(false);
  });

  it("runtimeError on a minority of runs with a healthy median is not retried", () => {
    const e = { code: "NO_FCP" };
    const s = [lhr(null, 0, 0, e), lhr(null, 0, 0, e), lhr(1, 700, 400), lhr(1, 700, 400), lhr(1, 700, 400)];
    expect(isNoPaintSamples(s)).toBe(false);
    expect(shouldRetryNoPaint(s, 0)).toBe(false);
  });

  it("an empty sample set is not no-paint", () => {
    expect(isNoPaintSamples([])).toBe(false);
  });
});

describe("lighthouse killChrome (chrome-launcher kill() may return undefined)", () => {
  it("does not throw when kill() returns undefined (sync, as on the Node 26 runner)", async () => {
    let called = 0;
    await expect(killChrome({ kill: () => { called++; return undefined; } })).resolves.toBeUndefined();
    expect(called).toBe(1);
  });
  it("swallows a rejected kill() promise and a synchronous throw", async () => {
    await expect(killChrome({ kill: () => Promise.reject(new Error("gone")) })).resolves.toBeUndefined();
    await expect(killChrome({ kill: () => { throw new Error("gone"); } })).resolves.toBeUndefined();
  });
});
