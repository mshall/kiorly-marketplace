/** Types for scripts/lighthouse-retry.mjs (the no-paint retry decision of lighthouse-audit.mjs). */
export const MAX_NO_PAINT_RETRIES: number;
export function isNoPaintSamples(samples: ReadonlyArray<unknown>): boolean;
export function shouldRetryNoPaint(samples: ReadonlyArray<unknown>, retriesDone: number): boolean;
export function killChrome(chrome: { kill: () => unknown }): Promise<void>;
