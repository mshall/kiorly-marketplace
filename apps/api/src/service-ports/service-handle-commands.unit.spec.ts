import { createServer, type Server } from 'node:http';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { HttpPortTransport } from '@kiorly/platform/service-ports/http-port-transport';
import { MemoryPortStateStore } from '@kiorly/platform/service-ports/port-state-store';
import { PortRegistry } from '@kiorly/platform/service-ports/port-registry';
import { PortServerController } from '@kiorly/platform/service-ports/port-server';
import { OwnerPortHandlers } from '@kiorly/platform/service-ports/owner-port-handlers';
import { OwnerPortRemote, remoteServiceHandle } from '@kiorly/platform/service-ports/owner-port-clients';

/**
 * Provider removal, stage 2: the COMMAND methods the marketplace calls on the provider's service handles (catalog.track and updateRating best effort,
 * surveys.recordFromReview and waitlist.join strict) over the signed HTTP wire, against the same server code the provider runs. Flags stay default OFF in the services.
 */
const SECRET = 'owner-ports-pair-secret-0123456789abcdef-xyz';
const SERVED = ['SERVICE_HANDLE_PROVIDER'];

describe('provider service handles: stage 2 commands over signed HTTP', () => {
  let server: Server; let baseUrl: string;
  const saved: Record<string, string | undefined> = {};
  const track = jest.fn(async () => undefined);
  const updateRating = jest.fn(async () => undefined);
  const recordFromReview = jest.fn(async (token: string, nps: number) => `survey:${token}:${nps}`);
  const join = jest.fn(async (sub: string, i: { providerId: string }) => ({ id: 'w1', sub, providerId: i.providerId, createdAt: new Date('2026-12-21T08:00:00.000Z') }));
  const bindings = new Map<unknown, unknown>([
    [SVC.catalog, { track, updateRating }],
    [SVC.surveys, { recordFromReview }],
    [SVC.waitlist, { join }],
  ]);
  const env = (over: object = {}) => ({ SEPARATION_PEER_PROVIDER_URL: baseUrl, SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'marketplace', ...over });
  const mk = (over: object = {}) => new OwnerPortRemote(new HttpPortTransport({ env: env(over), retries: 0, sleep: async () => {} }));

  beforeAll(async () => {
    for (const k of ['SEPARATION_PORT_SECRET', ...SERVED.map((n) => `SEPARATION_PORT_${n}_SERVE`)]) saved[k] = process.env[k];
    process.env.SEPARATION_PORT_SECRET = SECRET;
    for (const n of SERVED) process.env[`SEPARATION_PORT_${n}_SERVE`] = 'true';
    const registry = new PortRegistry();
    new OwnerPortHandlers(registry, { get: (t: unknown) => bindings.get(t) } as never, new ZoneReads()).onModuleInit();
    const ctl = new PortServerController(registry, new MemoryPortStateStore());
    server = createServer((rq, rs) => {
      const chunks: Buffer[] = []; rq.on('data', (c) => chunks.push(c)); rq.on('end', async () => {
        const [port, op] = (rq.url ?? '').replace('/api/v1/internal/ports/', '').split('/');
        const raw = Buffer.concat(chunks);
        const res = { status(n: number) { rs.statusCode = n; return res; }, json(b: unknown) { rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify(b)); }, setHeader: (k: string, v: string) => rs.setHeader(k, v) };
        await ctl.handle(port, op, { rawBody: raw, headers: rq.headers, body: raw.length ? JSON.parse(raw.toString()) : {} }, res);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { await new Promise((r) => server.close(r)); for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  beforeEach(() => jest.clearAllMocks());

  it('commands reach the owner binding with decoded arguments and return its answer (Dates restored)', async () => {
    const remote = mk();
    const catalog = remoteServiceHandle(remote, 'catalog') as { track: (n: string, d: object) => Promise<unknown>; updateRating: (id: string, avg: number, n: number) => Promise<unknown> };
    await catalog.track('review_submitted', { providerId: 'p1' }); expect(track).toHaveBeenCalledWith('review_submitted', { providerId: 'p1' });
    await catalog.updateRating('p1', 4.5, 12); expect(updateRating).toHaveBeenCalledWith('p1', 4.5, 12);
    const surveys = remoteServiceHandle(remote, 'surveys') as { recordFromReview: (t: string, n: number, c?: string) => Promise<string> };
    expect(await surveys.recordFromReview('tok', 9)).toBe('survey:tok:9');
    const waitlist = remoteServiceHandle(remote, 'waitlist') as { join: (s: string, i: object) => Promise<{ createdAt: Date; providerId: string }> };
    const w = await waitlist.join('sub1', { providerId: 'p9', typeId: 't1' }); expect(w.providerId).toBe('p9'); expect(w.createdAt).toEqual(new Date('2026-12-21T08:00:00.000Z'));
  });
  it('the same idempotency key replays the stored answer once; another key executes again', async () => {
    const remote = mk();
    const call = (key: string) => remote.call('service-handle-provider', 'command', { key: 'surveys', method: 'recordFromReview', args: ['tok2', 7] }, key);
    expect(await call('k1')).toBe('survey:tok2:7'); expect(await call('k1')).toBe('survey:tok2:7');
    expect(recordFromReview).toHaveBeenCalledTimes(1);
    await call('k2'); expect(recordFromReview).toHaveBeenCalledTimes(2);
  });
  it('a command without an idempotency key is refused (client always sends one, so call the port directly)', async () => {
    await expect(mk().call('service-handle-provider', 'command', { key: 'waitlist', method: 'join', args: ['s', { providerId: 'p' }] })).rejects.toBeDefined();
    expect(join).not.toHaveBeenCalled();
  });
  it('provider unreachable: best-effort commands (track, updateRating) are swallowed, strict ones (recordFromReview, join) are a typed 503', async () => {
    const down = mk({ SEPARATION_PEER_PROVIDER_URL: 'http://127.0.0.1:1' });
    const catalog = remoteServiceHandle(down, 'catalog') as { track: (n: string) => Promise<unknown>; updateRating: (id: string, a: number, n: number) => Promise<unknown> };
    await expect(catalog.track('x')).resolves.toBeUndefined(); await expect(catalog.updateRating('p', 4, 1)).resolves.toBeUndefined();
    const surveys = remoteServiceHandle(down, 'surveys') as { recordFromReview: (t: string, n: number) => Promise<unknown> };
    await expect(surveys.recordFromReview('t', 1)).rejects.toMatchObject({ response: { code: 'OWNER_PORT_UNAVAILABLE' } });
    const waitlist = remoteServiceHandle(down, 'waitlist') as { join: (s: string, i: object) => Promise<unknown> };
    await expect(waitlist.join('s', {})).rejects.toMatchObject({ response: { code: 'OWNER_PORT_UNAVAILABLE' } });
  });
  it('methods that are not exposed (partnerEnrolment.revoke, a command used as a read) stay 403', async () => {
    const remote = mk();
    await expect(remote.call('service-handle-provider', 'command', { key: 'partnerEnrolment', method: 'revoke', args: [] }, 'k3')).rejects.toMatchObject({ status: 403 });
    await expect(remote.call('service-handle-provider', 'read', { key: 'waitlist', method: 'join', args: [] })).rejects.toMatchObject({ status: 403 });
  });
});
