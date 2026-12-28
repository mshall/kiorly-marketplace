/**
 * Test-harness helper: retry a statement that lost a Postgres deadlock (40P01) or a serialization failure (40001).
 * The two-service reset TRUNCATEs the provider database while the provider process may still be running background work (outbox loop, profile refresh)
 * that holds row locks; Postgres then picks one side as the deadlock victim. The victim is safe to retry: the other transaction commits and the truncate goes through.
 * Any other error is rethrown at once; after the last attempt the ORIGINAL error is rethrown.
 */
export const DEADLOCK_BACKOFF_MS: readonly number[] = [100, 200, 400, 800, 1600];

const RETRYABLE = new Set(['40P01', '40001']);

export async function retryOnDeadlock<T>(fn: () => Promise<T>, backoffMs: readonly number[] = DEADLOCK_BACKOFF_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (!code || !RETRYABLE.has(code) || attempt >= backoffMs.length) throw e;
      await sleep(backoffMs[attempt]);
    }
  }
}
