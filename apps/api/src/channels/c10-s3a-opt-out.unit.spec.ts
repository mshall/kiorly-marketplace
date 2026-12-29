import { ApiError } from '@kiorly/platform/common/errors';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { WhatsAppBookingService } from './whatsapp-booking.service';

/**
 * Q-308 C10 slice S3a (Marketplace): the STOP keyword opt-out on the WhatsApp booking channel no longer writes `notificationPreference`; it asks the comms owner
 * (`NotificationPreferenceWrites.optOut`). The prisma double has no `upsert` on `notificationPreference` that works: a local write throws. Synthetic data only.
 */
const PHONE = '+201000000001';
function harness(optOut: jest.Mock | undefined, outbox?: unknown) {
  const conv = { id: 'conv1', sub: 'sub1', phone: PHONE, locale: 'en', state: 'IDLE', context: {} as object };
  const notificationPreference = { upsert: jest.fn(async () => { throw new Error('LOCAL notificationPreference.upsert must not be called'); }), update: jest.fn(), create: jest.fn() };
  const prisma = {
    channelConversation: {
      findUnique: jest.fn(async () => ({ id: conv.id })),
      upsert: jest.fn(async () => ({ ...conv })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { Object.assign(conv, data); return { ...conv }; }),
    },
    patientProfile: { findFirst: jest.fn(async () => ({ sub: 'sub1', market: 'EG', preferredLocale: 'en' })) },
    notificationPreference,
  };
  const patients = { hasConsent: jest.fn(async () => true), setConsent: jest.fn(async () => undefined) };
  const suppression = { add: jest.fn(async () => undefined) };
  const direct = { isRemote: jest.fn(() => false), send: jest.fn(async () => ({ ok: true })) };
  const booking = { release: jest.fn(async () => undefined) };
  const svc = new WhatsAppBookingService(
    prisma as never, { onInbound: jest.fn(), send: jest.fn(async () => ({ ok: true })) } as never, { isEnabled: jest.fn(async () => true) } as never, patients as never,
    { track: jest.fn() } as never, booking as never, { join: jest.fn() } as never, { assertLive: jest.fn(async () => undefined) } as never,
    suppression as never, { marketOf: jest.fn(async () => 'EG') } as never, direct as never,
    undefined, undefined, optOut ? { optOut } as never : undefined, outbox as never,
  );
  return { svc, conv, booking, prisma, notificationPreference, patients, suppression, direct };
}
const stop = { from: PHONE, text: 'STOP', providerRef: 'pref1', logId: 'log1' };

describe('WhatsApp STOP opt-out through the comms owner', () => {
  it('records the opt-out with the owner (WHATSAPP, nonce = inbound log id), no local write, then withdraws marketing consent and answers', async () => {
    const optOut = jest.fn(async () => undefined);
    const h = harness(optOut);
    await h.svc.handle(stop as never);
    expect(optOut).toHaveBeenCalledTimes(1);
    expect(optOut).toHaveBeenCalledWith('sub1', 'WHATSAPP', 'log1');
    expect(h.notificationPreference.upsert).not.toHaveBeenCalled();
    expect(h.suppression.add).toHaveBeenCalledTimes(1);
    expect(h.patients.setConsent).toHaveBeenCalledWith('sub1', 'MARKETING_WHATSAPP', false, { source: 'whatsapp', evidence: 'stop_keyword' });
    expect(h.direct.send).toHaveBeenCalledTimes(1);
  });

  it('owner failure: the typed 503, no local fallback write and no reply claiming it stopped, but marketing consent is still withdrawn and the held booking released', async () => {
    const optOut = jest.fn(async () => { throw new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'down'); });
    const h = harness(optOut);
    Object.assign(h.conv, { state: 'CONFIRM', context: { bookingId: 'bk1' } });
    await expect(h.svc.handle(stop as never)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
    expect(h.notificationPreference.upsert).not.toHaveBeenCalled();
    expect(h.patients.setConsent).toHaveBeenCalledWith('sub1', 'MARKETING_WHATSAPP', false, { source: 'whatsapp', evidence: 'stop_keyword' });
    expect(h.booking.release).toHaveBeenCalledWith('sub1', 'bk1');
    expect(h.conv.state).toBe('IDLE'); // the 503 does not roll the turn back to the released hold
    expect(h.direct.send).not.toHaveBeenCalled();
  });

  it('suppression owner failure: the typed 503 is held until local opt-out and hold release are done, no stopped reply, and the STOP stays retriable', async () => {
    const optOut = jest.fn(async () => undefined);
    const h = harness(optOut);
    h.suppression.add.mockRejectedValueOnce(new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'down'));
    Object.assign(h.conv, { state: 'CONFIRM', context: { bookingId: 'bk1' } });
    await expect(h.svc.handle(stop as never)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
    // the first owner error is held while the local effects run (a failed suppression write must not skip them)
    expect(h.patients.setConsent).toHaveBeenCalledWith('sub1', 'MARKETING_WHATSAPP', false, { source: 'whatsapp', evidence: 'stop_keyword' });
    expect(h.booking.release).toHaveBeenCalledWith('sub1', 'bk1');
    expect(h.conv.state).toBe('IDLE'); // the 503 does not roll the turn back to the released hold
    expect(h.direct.send).not.toHaveBeenCalled(); // never answered as stopped while the owner has not confirmed
    // redelivery of the same STOP: the suppression write is repeated (retriable), the opt-out reuses the same nonce, then the stopped reply is sent
    await h.svc.handle(stop as never);
    expect(h.suppression.add).toHaveBeenCalledTimes(2);
    expect(optOut.mock.calls.map((c) => (c as unknown[])[2])).toEqual(['log1', 'log1']);
    expect(h.direct.send).toHaveBeenCalledTimes(1);
  });

  it('no owner client wired fails closed the same way (never a local write)', async () => {
    const h = harness(undefined);
    await expect(h.svc.handle(stop as never)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
    expect(h.notificationPreference.upsert).not.toHaveBeenCalled();
  });

  it('handling the same inbound again after an owner failure repeats the SAME nonce (duplicate command idempotent) and then succeeds', async () => {
    let fail = true;
    const optOut = jest.fn(async () => { if (fail) throw new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'down'); });
    const h = harness(optOut);
    await expect(h.svc.handle(stop as never)).rejects.toBeInstanceOf(ApiError);
    fail = false;
    await h.svc.handle(stop as never);
    expect(optOut.mock.calls.map((c) => (c as unknown[])[2])).toEqual(['log1', 'log1']);
    expect(h.direct.send).toHaveBeenCalledTimes(1);
  });

  it('through hub.receive twice with the same providerRef: the redelivery is dropped as duplicate, and the queued opt-out is replayed with the SAME nonce', async () => {
    let fail = true;
    const optOut = jest.fn(async () => { if (fail) throw new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'down'); });
    const queued: { dedupeKey: string; type: string; payload: unknown }[] = [];
    const handlers = new Map<string, (e: { payload: unknown }) => Promise<void>>();
    const outbox = {
      register: (type: string, fn: (e: { payload: unknown }) => Promise<void>) => { handlers.set(type, fn); },
      enqueue: jest.fn(async (_db: unknown, e: (typeof queued)[number]) => { if (!queued.some((q) => q.dedupeKey === e.dedupeKey)) queued.push(e); }),
    };
    const h = harness(optOut, outbox);
    // the REAL receive() and onInbound() of the platform hub over an in-memory message log
    const rows: Record<string, unknown>[] = [];
    const messageLog = {
      findFirst: async ({ where }: { where: { providerRef: string } }) => rows.find((r) => r.providerRef === where.providerRef) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => { const row = { id: `log${rows.length + 1}`, ...data }; rows.push(row); return row; },
    };
    const hub = Object.assign(Object.create(MessagingHub.prototype), {
      prisma: { messageLog }, inbound: new Map(), replyRouters: [], windows: { touch: async () => undefined }, channelMode: () => 'mock', suppress: async () => undefined,
    }) as MessagingHub; // Object.create is `any`: assigning onto the class type would intersect its private fields into `never`
    (h.svc as unknown as { hub: MessagingHub }).hub = hub;
    h.svc.onModuleInit();
    const inbound = { channel: 'WHATSAPP' as const, from: PHONE, text: 'STOP', providerRef: 'wamid.1' };

    await expect(hub.receive(inbound)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
    await expect(hub.receive(inbound)).resolves.toMatchObject({ duplicate: true });
    expect(optOut).toHaveBeenCalledTimes(1);
    expect(queued).toHaveLength(1);
    expect(h.patients.setConsent).toHaveBeenCalledWith('sub1', 'MARKETING_WHATSAPP', false, { source: 'whatsapp', evidence: 'stop_keyword' });

    const replay = () => handlers.get(queued[0].type)!({ payload: queued[0].payload });
    await expect(replay()).rejects.toBeInstanceOf(ApiError); // still down: the row stays queued for the relay
    fail = false;
    await replay();
    expect(optOut.mock.calls.map((c) => (c as unknown[])[2])).toEqual(['log1', 'log1', 'log1']);
  });

  it('an inbound with neither log id nor provider ref has no stable nonce: fails closed, no owner call, no local write', async () => {
    const optOut = jest.fn(async () => undefined);
    const h = harness(optOut);
    await expect(h.svc.handle({ from: PHONE, text: 'STOP' } as never)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
    expect(optOut).not.toHaveBeenCalled();
    expect(h.notificationPreference.upsert).not.toHaveBeenCalled();
  });

  it('an unregistered number (no profile) writes no preference at all', async () => {
    const optOut = jest.fn(async () => undefined);
    const h = harness(optOut);
    h.prisma.patientProfile.findFirst.mockResolvedValue(null as never);
    await h.svc.handle({ ...stop, from: '+201000000099' } as never);
    expect(optOut).not.toHaveBeenCalled();
    expect(h.notificationPreference.upsert).not.toHaveBeenCalled();
  });
});
