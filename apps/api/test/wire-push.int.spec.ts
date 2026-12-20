import { createCtx, TestCtx } from './harness';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';

/** E38/E39 wiring: PUSH transport through the provider-adapter layer (FIXTURE_TESTED). Off = the old sender; on = the port; a failure is never reported as success. */
describe('push wiring (KX_WIRE_PUSH)', () => {
  let c: TestCtx; let svc: ProvidersService; let hub: MessagingHub;
  const msg = (id: string, to = 'fcm-token-ok-1') => ({ messageId: id, channel: 'PUSH' as const, to, templateId: 't', locale: 'en', subject: 'Hello', body: 'World', data: { screen: 'bookings' } });
  beforeAll(async () => { c = await createCtx(); svc = c.get(ProvidersService); hub = c.get(MessagingHub); });
  afterAll(async () => { delete process.env.KX_WIRE_PUSH; await c.close(); });
  beforeEach(async () => { delete process.env.KX_WIRE_PUSH; svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging' } as never, doc: null }); await c.prisma.providerAudit.deleteMany({}); });

  it('flag OFF (default): the legacy push sender is used and the provider layer is never called', async () => {
    const r = await hub.send(msg('m-off-1')); expect(r.status).toBe('SENT'); expect(await c.prisma.providerAudit.count()).toBe(0);
  });

  it('wiring ON but the push family flag OFF: the send FAILS (never simulated as success), the message log says so, nothing is called', async () => {
    process.env.KX_WIRE_PUSH = 'true';
    const r = await hub.send(msg('m-on-off-1')); expect(r.ok).toBe(false); expect(r.error).toBe('FLAG_OFF'); expect(r.status).toBe('FAILED');
    expect(await c.prisma.providerAudit.count()).toBe(0);
  });

  it('wiring ON and family ON (fixture): SENT through the port with an audit row (no token, no text), one send per message id, an invalid token is reported as such', async () => {
    process.env.KX_WIRE_PUSH = 'true';
    svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging', PROVIDERS_PUSH_ENABLED: '1' } as never, doc: null });
    const r = await hub.send(msg('m-on-1')); expect(r).toMatchObject({ ok: true, status: 'SENT' });
    const rows = await c.prisma.providerAudit.findMany({ where: { family: 'push' } }); expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ provenance: 'SIMULATED', operation: 'send', outcome: 'OK' });
    expect(JSON.stringify(rows)).not.toMatch(/fcm-token-ok-1|Hello|World/);
    const again = await hub.send(msg('m-on-1')); expect(again.ok).toBe(false); expect(again.error).toBe('DUPLICATE_REQUEST'); // the same message id is never sent twice
    const dead = await hub.send(msg('m-on-2', 'dead#decline')); expect(dead.ok).toBe(false);
  });
});
