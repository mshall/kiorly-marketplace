import { DEADLOCK_BACKOFF_MS, retryOnDeadlock } from '../test/retry-on-deadlock';

const pgError = (code: string, message = 'error: deadlock detected') => Object.assign(new Error(message), { code });
const noSleep = (log: number[]) => async (ms: number) => { log.push(ms); };

describe('retryOnDeadlock (two-service reset helper)', () => {
  it('retries 40P01 twice, then succeeds, with the configured backoff', async () => {
    let calls = 0; const slept: number[] = [];
    const r = await retryOnDeadlock(async () => { calls++; if (calls <= 2) throw pgError('40P01'); return 'ok'; }, DEADLOCK_BACKOFF_MS, noSleep(slept));
    expect(r).toBe('ok'); expect(calls).toBe(3); expect(slept).toEqual([100, 200]);
  });

  it('retries a serialization failure (40001)', async () => {
    let calls = 0;
    await expect(retryOnDeadlock(async () => { calls++; if (calls === 1) throw pgError('40001', 'could not serialize'); return 7; }, DEADLOCK_BACKOFF_MS, noSleep([]))).resolves.toBe(7);
    expect(calls).toBe(2);
  });

  it('rethrows a non-retryable error immediately', async () => {
    let calls = 0; const slept: number[] = []; const boom = pgError('23505', 'duplicate key');
    await expect(retryOnDeadlock(async () => { calls++; throw boom; }, DEADLOCK_BACKOFF_MS, noSleep(slept))).rejects.toBe(boom);
    expect(calls).toBe(1); expect(slept).toEqual([]);
  });

  it('rethrows the original error after the attempts are exhausted (1 + 5 retries)', async () => {
    let calls = 0; const slept: number[] = []; const last = pgError('40P01');
    await expect(retryOnDeadlock(async () => { calls++; throw last; }, DEADLOCK_BACKOFF_MS, noSleep(slept))).rejects.toBe(last);
    expect(calls).toBe(6); expect(slept).toEqual([100, 200, 400, 800, 1600]);
  });
});
