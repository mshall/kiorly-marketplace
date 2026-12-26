import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { trackHttpDrain } from '../../test/http-drain';

/** Regression for the two-service shard-10 teardown flake: a request that is still being handled when the harness closes must finish BEFORE the app (and its pg pool) is closed. */
describe('trackHttpDrain', () => {
  const start = async (handler: http.RequestListener) => {
    const server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { server, port: (server.address() as AddressInfo).port };
  };
  const call = (port: number) => new Promise<number>((resolve, reject) => http.get({ host: '127.0.0.1', port, agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); }).on('error', reject));

  it('waits for an in-flight handler to finish, and nothing runs after drain() returns', async () => {
    let handlerFinishedAt = 0; let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { server, port } = await start(async (_req, res) => { await gate; handlerFinishedAt = Date.now(); res.end('ok'); });
    const drain = trackHttpDrain(server);
    const pending = call(port);
    await new Promise((r) => setTimeout(r, 50));
    expect(drain.inFlight()).toBe(1);
    const draining = drain.drain(2_000);
    setTimeout(release, 150);
    const r = await draining;
    expect(handlerFinishedAt).toBeGreaterThan(0); // the handler completed before drain() resolved
    expect(r).toMatchObject({ inFlightAtStart: 1, remaining: 0 });
    expect(await pending).toBe(200);
    await expect(call(port)).rejects.toThrow(); // the listener is closed: a poll arriving now is refused, not half-served
  });

  it('is bounded: a handler that never ends is reported as remaining after the limit, and drain is idempotent', async () => {
    const { server, port } = await start(() => undefined);
    const drain = trackHttpDrain(server);
    call(port).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 50));
    const r = await drain.drain(200);
    expect(r.remaining).toBe(1);
    expect((await drain.drain(50)).remaining).toBe(1);
    server.closeAllConnections();
  });

  it('with nothing in flight it returns at once', async () => {
    const { server } = await start((_req, res) => res.end('x'));
    const r = await trackHttpDrain(server).drain();
    expect(r).toMatchObject({ inFlightAtStart: 0, remaining: 0 });
    expect(r.waitedMs).toBeLessThan(500);
  });
});
