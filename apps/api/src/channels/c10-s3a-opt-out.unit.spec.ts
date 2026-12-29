import { ApiError } from '@kiorly/platform/common/errors';
import { WhatsAppBookingService } from './whatsapp-booking.service';

/**
 * Q-308 C10 slice S3a (Marketplace): the STOP keyword opt-out on the WhatsApp booking channel no longer writes `notificationPreference`; it asks the comms owner
 * (`NotificationPreferenceWrites.optOut`). The prisma double has no `upsert` on `notificationPreference` that works: a local write throws. Synthetic data only.
 */
const PHONE = '+201000000001';
function harness(optOut: jest.Mock | undefined) {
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
  const svc = new WhatsAppBookingService(
    prisma as never, { onInbound: jest.fn(), send: jest.fn(async () => ({ ok: true })) } as never, { isEnabled: jest.fn(async () => true) } as never, patients as never,
    { track: jest.fn() } as never, { release: jest.fn(async () => undefined) } as never, { join: jest.fn() } as never, { assertLive: jest.fn(async () => undefined) } as never,
    suppression as never, { marketOf: jest.fn(async () => 'EG') } as never, direct as never,
    undefined, undefined, optOut ? { optOut } as never : undefined,
  );
  return { svc, prisma, notificationPreference, patients, suppression, direct };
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

  it('owner failure: the inbound fails with the typed 503 (so it is retried), no local fallback write, no consent change, no reply claiming it stopped', async () => {
    const optOut = jest.fn(async () => { throw new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'down'); });
    const h = harness(optOut);
    await expect(h.svc.handle(stop as never)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
    expect(h.notificationPreference.upsert).not.toHaveBeenCalled();
    expect(h.patients.setConsent).not.toHaveBeenCalled();
    expect(h.direct.send).not.toHaveBeenCalled();
  });

  it('no owner client wired fails closed the same way (never a local write)', async () => {
    const h = harness(undefined);
    await expect(h.svc.handle(stop as never)).rejects.toMatchObject({ code: 'OWNER_PORT_UNAVAILABLE' });
    expect(h.notificationPreference.upsert).not.toHaveBeenCalled();
  });

  it('retry of the same inbound after an owner failure repeats the SAME nonce (duplicate command idempotent) and then succeeds', async () => {
    let fail = true;
    const optOut = jest.fn(async () => { if (fail) throw new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'down'); });
    const h = harness(optOut);
    await expect(h.svc.handle(stop as never)).rejects.toBeInstanceOf(ApiError);
    fail = false;
    await h.svc.handle(stop as never);
    expect(optOut.mock.calls.map((c) => (c as unknown[])[2])).toEqual(['log1', 'log1']);
    expect(h.direct.send).toHaveBeenCalledTimes(1);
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
