import type { Server } from 'node:http';

/**
 * Two-service harness: the provider process calls the marketplace's signed port server (`/api/v1/internal/ports/*`) on a fixed port, and polls it about every second
 * (MARKET_PROFILE_REFRESH_MS=1000). A handler that is still running when the suite closes the app keeps going after `closeAllConnections()` (destroying the socket does not
 * cancel the handler); its Prisma/pg work then runs on a closed pool, and on its error path `KvPortStateStore.release` opens a new pg connection after Jest has torn the environment
 * down ("require a file after the Jest environment has been torn down", then `Cannot read properties of undefined (reading 'Socket')` in the NEXT suite of the same worker).
 * This tracker stops the listener first and waits (bounded) for every in-flight request to finish its response, so nothing is running when the app and its pool close.
 */
export interface HttpDrain {
  /** Stop listening, then wait until every request that was in flight has finished (or `limitMs` passed). Idempotent. Returns what it saw, for the close log. */
  drain(limitMs?: number): Promise<{ inFlightAtStart: number; remaining: number; waitedMs: number }>;
  inFlight(): number;
}

/** An aborted response (client gone, `close` without `finish`) cannot tell us when its handler ends: it is counted for this long, then released. */
const ORPHAN_GRACE_MS = 250;

export function trackHttpDrain(server: Server): HttpDrain {
  let inflight = 0;
  let stopped = false;
  const waiters = new Set<() => void>();
  const settle = () => { if (inflight === 0) for (const w of [...waiters]) w(); };
  server.on('request', (_req, res) => {
    inflight += 1;
    let done = false;
    const end = () => { if (done) return; done = true; inflight -= 1; settle(); };
    res.once('finish', end);
    res.once('close', () => { if (!res.writableFinished) setTimeout(end, ORPHAN_GRACE_MS).unref(); else end(); });
  });
  return {
    inFlight: () => inflight,
    async drain(limitMs = 5_000) {
      const t0 = Date.now(); const inFlightAtStart = inflight;
      if (!stopped) { stopped = true; if (server.listening) server.close(); // not awaited: its callback only fires once every connection (including the in-flight ones we wait for below) has ended
         server.closeIdleConnections?.(); } // new requests are refused from here; open keep-alive sockets stay until their request ends
      if (inflight > 0) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          new Promise<void>((r) => { waiters.add(r); settle(); }),
          new Promise<void>((r) => { timer = setTimeout(r, limitMs); }),
        ]);
        if (timer) clearTimeout(timer);
      }
      server.closeIdleConnections?.(); // keep-alive sockets that went idle while we waited must not accept a late request
      return { inFlightAtStart, remaining: inflight, waitedMs: Date.now() - t0 };
    },
  };
}
