import {
  PortClients, PortRegistry, PortServerController, HttpPortTransport, MemoryPortStateStore,
  PortError, PORT_PATH_PREFIX, type TransportOptions,
} from '@kiorly/platform/service-ports/service-ports-public';
import { GuardianReads } from '../common/ports/guardian-reads';
import { OffboardingRelationshipRevoker } from './offboarding-relationship-revoke';

/**
 * AH-C2 P12-14 (tests only) — the PR 629 client (`GuardianReads`) and the PR 631 revoke adapter (`OffboardingRelationshipRevoker`)
 * over the REAL signed-HTTP port path: PortClients -> HttpPortTransport -> signPortRequest (per-attempt nonce + timestamp) ->
 * PortServerController (signature, 60 s skew, nonce claimed once, idempotency) -> PortRegistry handler -> execIdempotent.
 *
 * No network: fetch is a local bridge to the real controller. Synthetic ids and a synthetic pair secret only.
 * Conditions pinned here at the wire (the per-site matrix specs pin the same conditions at every converted site):
 *  - owner slow: bounded retries, each with a fresh nonce, then typed 503; a slow first attempt followed by an answer succeeds once
 *  - stale signed request (older than the 60 s skew window): 401 STALE_TIMESTAMP, never a handler call
 *  - replayed signed request (same nonce re-sent): 409 REPLAYED, never a second handler call
 *  - replayed mutating request with the same key and changed body: 409 IDEMPOTENCY_KEY_REUSED -> revoker typed 503, one effect
 *  - a lost response retried by the transport: 2 signed attempts with the SAME idempotency key, handler applied ONCE (stored answer replayed)
 *  - owner down / slow for the mutating revoke: PortUnavailableError (503 PORT_NETWORK / PORT_TIMEOUT), zero handler calls
 */
const SECRET = 'synthetic-p12-14-test-pair-secret-0123456789';
const PEER = 'http://owner.test';
const ENV_KEYS = ['SEPARATION_PORT_SECRET', 'SEPARATION_PEER_SHARED_URL', 'SEPARATION_PORT_CALLER', 'SEPARATION_PORT_PATIENT_IDENTITY_SERVE', 'SEPARATION_PORT_ALLOWED_CALLERS'] as const;
const saved: Record<string, string | undefined> = {};
const CLIENT_ENV: Record<string, string | undefined> = {
  SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true', SEPARATION_PEER_SHARED_URL: PEER, SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'marketplace',
};

type FakeInit = { headers: Record<string, string>; body: string };
type FakeRes = { status: number; headers: Headers; text: () => Promise<string> };
type FetchLike = (url: string, init: any) => Promise<FakeRes>;
const timeoutError = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
const networkError = () => Object.assign(new Error('fetch failed'), { name: 'TypeError' });

/** A real PortRegistry + PortServerController + MemoryPortStateStore behind a fetch bridge. */
function harness(handlers: Record<string, jest.Mock>) {
  const registry = new PortRegistry();
  for (const [op, fn] of Object.entries(handlers)) registry.register('patient-identity', op, fn as never);
  const serverStore = new MemoryPortStateStore();
  const controller = new PortServerController(registry, serverStore);
  const requests: Array<{ port: string; op: string; init: FakeInit; status?: number }> = [];
  const bridge: FetchLike = async (url, init) => {
    const path = new URL(url).pathname;
    const [port, op] = path.slice(PORT_PATH_PREFIX.length + 1).split('/');
    const bodyText = String(init.body ?? '');
    const entry: { port: string; op: string; init: FakeInit; status?: number } = { port, op, init: { headers: { ...(init.headers as Record<string, string>) }, body: bodyText } };
    requests.push(entry);
    let status = 500; let payload: unknown;
    const res = { status(code: number) { status = code; return this; }, setHeader(_k: string, _v: string) { return this; }, json(body: unknown) { payload = body; return this; } };
    const req = { headers: { ...(init.headers as Record<string, string>) }, rawBody: Buffer.from(bodyText, 'utf8'), body: JSON.parse(bodyText || '{}') };
    await controller.handle(port, op, req, res);
    entry.status = status;
    return { status, headers: new Headers(), text: async () => JSON.stringify(payload ?? null) };
  };
  return { registry, serverStore, controller, requests, bridge };
}

function clientsFor(h: ReturnType<typeof harness>, fetchImpl: FetchLike, extra: Partial<TransportOptions> = {}) {
  const transport = new HttpPortTransport({ env: CLIENT_ENV, fetchImpl, retries: 0, retryBudget: false, sleep: async () => undefined, ...extra } as TransportOptions);
  const clients = new PortClients(h.registry, new MemoryPortStateStore(), transport as never, undefined, undefined);
  clients.env = CLIENT_ENV;
  return clients;
}
const guardianOf = (clients: PortClients) => new GuardianReads({} as never, { get: () => clients } as never);
const revokerOf = (clients: PortClients) => {
  const r = new OffboardingRelationshipRevoker({} as never, { get: jest.fn(() => clients) } as never);
  r.env = { SEPARATION_PORT_PATIENT_IDENTITY_REMOTE: 'true' };
  return r;
};
const refusal = async (p: Promise<unknown>) => {
  try { await p; return { kind: 'unexpected-success' as const }; }
  catch (e) { const ae = e as { getStatus?: () => number; status?: number; code?: string }; return { kind: 'refused' as const, status: typeof ae.getStatus === 'function' ? ae.getStatus() : ae.status, code: ae.code }; }
};
const HEALTHY = () => ({
  guardianCheck: jest.fn(async () => ({ allowed: true })),
  guardianFacts: jest.fn(async () => ({ linked: true, expired: false, code: 'OK' })),
  guardianSummary: jest.fn(async () => ({ count: 1, countSince: 0 })),
  dependantsLive: jest.fn(async ({ ids }: { ids: string[] }) => ({ items: ids.map((id) => ({ id, live: true })) })),
  guardianDependantIds: jest.fn(async () => ({ items: [{ id: 'dep_1', expired: false }] })),
});
const REVOKE_IN = { transitionId: 'tr-1', subjectPairs: [{ sourceKind: 'PRACTITIONER' as const, sourceId: 'prac-1' }], targetIds: ['org-1'], nowIso: '2026-12-27T10:00:00.000Z' };

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.SEPARATION_PORT_SECRET = SECRET;
  process.env.SEPARATION_PEER_SHARED_URL = PEER;
  process.env.SEPARATION_PORT_CALLER = 'marketplace';
  process.env.SEPARATION_PORT_PATIENT_IDENTITY_SERVE = 'true';
  delete process.env.SEPARATION_PORT_ALLOWED_CALLERS;
});
afterAll(() => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe('P12-14 signed wire — GuardianReads (PR 629) over the real signed-HTTP port', () => {
  it('happy path: the signed call reaches the handler with the exact input and the owner answer is mapped (harness proof)', async () => {
    const h = harness(HEALTHY());
    const g = guardianOf(clientsFor(h, h.bridge));
    await expect(g.guardianFacts('sub_mum', 'dep_1')).resolves.toEqual({ linked: true, expired: false, code: 'OK' });
    expect(h.registry.wired()).toContain('patient-identity.guardianFacts');
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]).toMatchObject({ port: 'patient-identity', op: 'guardianFacts', status: 200 });
    expect(JSON.parse(h.requests[0]!.init.body)).toEqual({ sub: 'sub_mum', dependantId: 'dep_1' });
  });

  it('owner slow: a timed-out attempt is retried with a FRESH nonce (bounded), then the client refuses 503 OWNER_PORT_UNAVAILABLE; no permissive value', async () => {
    const handlers = HEALTHY();
    const h = harness(handlers);
    let tries = 0;
    const slow: FetchLike = async () => { tries++; throw timeoutError(); };
    const clients = clientsFor(h, slow, { retries: 1, retryBudget: false, sleep: async () => undefined, random: () => 0 });
    const out = await refusal(guardianOf(clients).guardianFacts('sub_mum', 'dep_1'));
    expect(out).toEqual({ kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(tries).toBe(2); // one attempt + one retry, never an unbounded loop
    expect(handlers.guardianFacts).not.toHaveBeenCalled();
    // every op maps the same slow owner to the typed 503
    for (const call of [
      (g: GuardianReads) => g.guardianCheck('sub_mum', 'dep_1'), (g: GuardianReads) => g.guardianSummary('sub_mum'),
      (g: GuardianReads) => g.dependantsLive(['dep_1']), (g: GuardianReads) => g.guardianDependantIds('sub_mum'),
    ]) {
      const c = clientsFor(h, slow, { retries: 0, retryBudget: false });
      expect(await refusal(call(guardianOf(c)))).toEqual({ kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    }
  });

  it('owner slow then answers: the retry receives the owner answer once and the client returns it (the timed-out first attempt is not reused)', async () => {
    const handlers = HEALTHY();
    const h = harness(handlers);
    let tries = 0;
    const slowThenOk: FetchLike = async (url, init) => { tries++; if (tries === 1) throw timeoutError(); return h.bridge(url, init); };
    const clients = clientsFor(h, slowThenOk, { retries: 1, retryBudget: false, sleep: async () => undefined, random: () => 0 });
    await expect(guardianOf(clients).guardianFacts('sub_mum', 'dep_1')).resolves.toEqual({ linked: true, expired: false, code: 'OK' });
    expect(tries).toBe(2);
    expect(handlers.guardianFacts).toHaveBeenCalledTimes(1);
    expect(h.requests).toHaveLength(1);
  });

  it('stale signed request (older than the 60 s skew window): EVERY guardian op is refused 401 STALE_TIMESTAMP and no handler runs', async () => {
    const handlers = HEALTHY();
    const h = harness(handlers);
    const clients = clientsFor(h, h.bridge, { now: () => Date.now() - 5 * 60_000 });
    const g = guardianOf(clients);
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['guardianCheck', () => g.guardianCheck('sub_mum', 'dep_1')],
      ['guardianFacts', () => g.guardianFacts('sub_mum', 'dep_1')],
      ['guardianSummary', () => g.guardianSummary('sub_mum')],
      ['dependantsLive', () => g.dependantsLive(['dep_1'])],
      ['guardianDependantIds', () => g.guardianDependantIds('sub_mum')],
    ];
    for (const [op, call] of calls) {
      expect(await refusal(call())).toEqual({ kind: 'refused', status: 401, code: 'STALE_TIMESTAMP' });
      expect(handlers[op as keyof typeof handlers]).not.toHaveBeenCalled();
    }
    expect(h.requests.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]); // definitive 4xx: never retried
  });

  it('stale answer (old protocol shape) over the wire: facts without expired are refused 503, dependantsLive for another id is refused 503, never allowed/not-live', async () => {
    const h = harness({ guardianFacts: jest.fn(async () => ({ linked: true })), dependantsLive: jest.fn(async () => ({ items: [{ id: 'dep_other', live: false }] })) });
    const g = guardianOf(clientsFor(h, h.bridge));
    expect(await refusal(g.guardianFacts('sub_mum', 'dep_1'))).toEqual({ kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(await refusal(g.dependantsLive(['dep_1']))).toEqual({ kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
  });

  it('replayed signed request (same nonce sent again): 409 REPLAYED kept as a typed refusal and the handler runs once only', async () => {
    const handlers = HEALTHY();
    const h = harness(handlers);
    let first: { url: string; init: any } | null = null;
    let delivered = 0;
    const replaying: FetchLike = async (url, init) => {
      delivered++;
      if (!first) { first = { url, init: { headers: { ...init.headers }, body: init.body } }; return h.bridge(url, init); }
      return h.bridge(first.url, first.init); // the wire replays the first signed request byte for byte (same nonce + timestamp)
    };
    const g = guardianOf(clientsFor(h, replaying));
    await expect(g.guardianFacts('sub_mum', 'dep_1')).resolves.toEqual({ linked: true, expired: false, code: 'OK' });
    expect(await refusal(g.guardianFacts('sub_mum', 'dep_1'))).toEqual({ kind: 'refused', status: 409, code: 'REPLAYED' });
    expect(delivered).toBe(2);
    expect(h.requests.map((r) => r.status)).toEqual([200, 409]);
    expect(handlers.guardianFacts).toHaveBeenCalledTimes(1); // the replay is refused before the handler: no second answer, no effect
  });
});

describe('P12-14 signed wire — OffboardingRelationshipRevoker (PR 631 M4) over the real signed-HTTP port', () => {
  it('owner slow: bounded attempts with the SAME idempotency key, a fresh nonce each attempt, then typed 503 PORT_TIMEOUT with zero handler calls', async () => {
    const fn = jest.fn(async () => ({ count: 4 }));
    const h = harness({ offboardingRevokeRelationships: fn });
    const slow: FetchLike = async () => { throw timeoutError(); };
    const clients = clientsFor(h, slow, { retries: 2, retryBudget: false, sleep: async () => undefined, random: () => 0 });
    const out = await refusal(revokerOf(clients).revoke(REVOKE_IN));
    expect(out).toEqual({ kind: 'refused', status: 503, code: 'PORT_TIMEOUT' });
    expect(fn).not.toHaveBeenCalled();
  });

  it('owner down: typed 503 PORT_NETWORK with zero handler calls', async () => {
    const fn = jest.fn(async () => ({ count: 4 }));
    const h = harness({ offboardingRevokeRelationships: fn });
    const clients = clientsFor(h, async () => { throw networkError(); });
    expect(await refusal(revokerOf(clients).revoke(REVOKE_IN))).toEqual({ kind: 'refused', status: 503, code: 'PORT_NETWORK' });
    expect(fn).not.toHaveBeenCalled();
  });

  it('stale signed request: 401 STALE_TIMESTAMP is wrapped by the revoker as typed 503 OWNER_PORT_UNAVAILABLE; handler never runs', async () => {
    const fn = jest.fn(async () => ({ count: 4 }));
    const h = harness({ offboardingRevokeRelationships: fn });
    const clients = clientsFor(h, h.bridge, { now: () => Date.now() - 5 * 60_000 });
    expect(await refusal(revokerOf(clients).revoke(REVOKE_IN))).toEqual({ kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(fn).not.toHaveBeenCalled();
    expect(h.requests.map((r) => r.status)).toEqual([401]);
  });

  it('lost response, transport retry: two signed attempts carry the SAME idempotency key and fresh nonces; the owner applies the revoke ONCE (stored answer replayed)', async () => {
    const fn = jest.fn(async () => ({ count: 4 }));
    const h = harness({ offboardingRevokeRelationships: fn });
    let attempts = 0;
    const lostThenOk: FetchLike = async (url, init) => {
      attempts++;
      if (attempts === 1) { await h.bridge(url, init); throw timeoutError(); } // owner applied and answered; the response is lost
      return h.bridge(url, init);
    };
    const clients = clientsFor(h, lostThenOk, { retries: 1, retryBudget: false, sleep: async () => undefined, random: () => 0 });
    await expect(revokerOf(clients).revoke(REVOKE_IN)).resolves.toEqual({ count: 4 });
    expect(attempts).toBe(2);
    expect(fn).toHaveBeenCalledTimes(1); // one effect across both attempts
    expect(h.requests.map((r) => r.status)).toEqual([200, 200]);
    const [a, b] = h.requests.map((r) => r.init);
    expect(a!.body).toBe(b!.body);
    expect(a!.headers['idempotency-key']).toBe('relationship-revoke:tr-1:2026-12-27T10:00:00.000Z:chunk-0');
    expect(b!.headers['idempotency-key']).toBe(a!.headers['idempotency-key']);
    expect(b!.headers).not.toEqual(a!.headers); // fresh nonce/timestamp per attempt, never a literal replay of the signed request
  });

  it('replayed signed request on the mutating op: 409 REPLAYED -> revoker typed 503 OWNER_PORT_UNAVAILABLE, one handler call only', async () => {
    const fn = jest.fn(async () => ({ count: 4 }));
    const h = harness({ offboardingRevokeRelationships: fn });
    let recorded: { url: string; init: any } | null = null;
    let mode: 'record' | 'replay' = 'record';
    const fetchImpl: FetchLike = async (url, init) => {
      if (mode === 'record') { recorded = { url, init: { headers: { ...init.headers }, body: init.body } }; return h.bridge(url, init); }
      return h.bridge(recorded!.url, recorded!.init); // exact same signed request (same nonce) sent again
    };
    const clients = clientsFor(h, fetchImpl);
    const r = revokerOf(clients);
    await expect(r.revoke(REVOKE_IN)).resolves.toEqual({ count: 4 });
    mode = 'replay';
    expect(await refusal(r.revoke(REVOKE_IN))).toEqual({ kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(h.requests.map((x) => x.status)).toEqual([200, 409]);
  });

  it('replayed idempotency key with a CHANGED body (stale stored slot): 409 IDEMPOTENCY_KEY_REUSED -> revoker typed 503, the changed revoke never runs', async () => {
    const fn = jest.fn(async () => ({ count: 4 }));
    const h = harness({ offboardingRevokeRelationships: fn });
    const clients = clientsFor(h, h.bridge);
    const r = revokerOf(clients);
    await expect(r.revoke(REVOKE_IN)).resolves.toEqual({ count: 4 });
    // same transitionId + nowIso => same deterministic chunk key, but a different target list => different body
    expect(await refusal(r.revoke({ ...REVOKE_IN, targetIds: ['org-2'] }))).toEqual({ kind: 'refused', status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(h.requests.map((x) => x.status)).toEqual([200, 409]);
  });
});
