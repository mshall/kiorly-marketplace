// No-paint decision for scripts/lighthouse-audit.mjs. A page whose median Lighthouse result has no paint at all (performance 0 with LCP 0 and FCP 0, or a
// runtimeError such as NO_FCP on most runs) means the shared Chrome stalled, not that the page is slow. Such a page is re-measured ONCE on a fresh Chrome.
// Gate-preserving: a real low score is never retried, a second no-paint still fails, no budget or threshold lives here.
export const MAX_NO_PAINT_RETRIES = 1;

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const num = (lhr, id) => lhr?.audits?.[id]?.numericValue ?? 0;

/** @param {Array<object>} samples lhr results of one page and form factor */
export function isNoPaintSamples(samples) {
  if (!samples || samples.length === 0) return false;
  const withError = samples.filter((s) => s?.runtimeError).length;
  if (withError * 2 > samples.length) return true;
  const perf = median(samples.map((s) => (s?.categories?.performance?.score ?? 0) * 100));
  return perf === 0 && median(samples.map((s) => num(s, "largest-contentful-paint"))) === 0 && median(samples.map((s) => num(s, "first-contentful-paint"))) === 0;
}

/** @param {Array<object>} samples @param {number} retriesDone */
export const shouldRetryNoPaint = (samples, retriesDone) => retriesDone < MAX_NO_PAINT_RETRIES && isNoPaintSamples(samples);

/** chrome-launcher's kill() returns a promise on some runtimes and undefined on others (seen on the Node 26 runner): never chain on its result. A dead Chrome is not an error. @param {{ kill: () => unknown }} chrome */
export async function killChrome(chrome) {
  try { await Promise.resolve(chrome.kill()); } catch { /* already gone */ }
}
