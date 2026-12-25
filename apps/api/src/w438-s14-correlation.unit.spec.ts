import { setupApp } from './app.setup';
import { currentCorrelation, outboundCorrelationHeaders } from '@kiorly/platform/observability/observability-public';

/** G01 S14 R023 (W438): the request correlation module is installed first on the real app setup (FIXTURE_TESTED, no network). */
describe('request correlation is installed by the app setup', () => {
  const build = () => {
    const calls: Array<{ path?: string; fns: Array<(...a: any[]) => unknown> }> = [];
    const app: any = {
      setGlobalPrefix: () => undefined, useGlobalPipes: () => undefined, useGlobalFilters: () => undefined, useBodyParser: () => undefined,
      use: (...a: any[]) => { const path = typeof a[0] === 'string' ? a[0] : undefined; calls.push({ path, fns: a.filter((x) => typeof x === 'function') }); },
    };
    setupApp(app);
    return calls;
  };

  it('the first middleware is path-less (every route) and echoes a valid x-request-id on the response', () => {
    const calls = build();
    expect(calls[0].path).toBeUndefined();
    const set: Record<string, string> = {};
    let seen: ReturnType<typeof currentCorrelation>;
    calls[0].fns[0]({ headers: { 'x-request-id': 'req-w438-1' } }, { setHeader: (n: string, v: string) => { set[n] = v; } }, () => { seen = currentCorrelation(); });
    expect(set['x-request-id']).toBe('req-w438-1');
    expect(seen!.requestId).toBe('req-w438-1');
  });

  it('inside a request scope the outgoing service-port headers carry the same request id and a W3C traceparent; outside it they are empty', () => {
    const calls = build();
    let out: Record<string, string> = {};
    calls[0].fns[0]({ headers: { 'x-request-id': 'req-w438-2' } }, { setHeader: () => undefined }, () => { out = outboundCorrelationHeaders(); });
    expect(out['x-request-id']).toBe('req-w438-2');
    expect(out.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);
    expect(outboundCorrelationHeaders()).toEqual({});
  });

  it('an untrusted request id (CR/LF, too long, odd characters) is replaced by a fresh one, never echoed', () => {
    const calls = build();
    for (const bad of ['a\r\nSet-Cookie: s=1', 'x'.repeat(65), 'has space', '"quoted"']) {
      const set: Record<string, string> = {};
      calls[0].fns[0]({ headers: { 'x-request-id': bad } }, { setHeader: (n: string, v: string) => { set[n] = v; } }, () => undefined);
      expect(set['x-request-id']).not.toBe(bad);
      expect(set['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});
