/**
 * P12-02-5b: a remote booking reply failure must not be acknowledged.
 * Synthetic numbers only. No local hub send on the remote path.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { ApiError } from '@kiorly/platform/common/errors';
import { WhatsAppBookingService } from './whatsapp-booking.service';

const PHONE = '+201000000001';
const SLOT = { startsAt: '2026-12-29T08:00:00.000Z', endsAt: '2026-12-29T08:20:00.000Z' };

function harness(send: (args: { msg: { templateId: string } }) => Promise<{ ok: boolean; error?: string; retryable?: boolean }>, remote = true) {
  const conv: Record<string, unknown> = {
    id: 'c1', phone: PHONE, channel: 'WHATSAPP', state: 'CHOOSE_SLOT',
    context: { providerId: 'p1', typeId: 't1', doctor: 'D', slots: [SLOT] },
    locale: 'en', sub: 'sub1', expiresAt: new Date(Date.now() + 3_600_000), lastInboundAt: new Date(),
  };
  const sent: string[] = [];
  const released: string[] = [];
  const prisma = {
    channelConversation: {
      findUnique: jest.fn(async () => ({ id: conv.id })),
      upsert: jest.fn(async () => ({ ...conv, context: { ...(conv.context as object) } })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(conv, data);
        if (data.context) conv.context = { ...(data.context as object) };
        return { ...conv };
      }),
    },
    patientProfile: { findFirst: jest.fn(async () => ({ sub: 'sub1', market: 'EG', preferredLocale: 'en' })) },
    notificationPreference: { upsert: jest.fn(async () => ({})) },
  };
  const booking = {
    createIntent: jest.fn(async () => ({ id: 'hold1' })),
    release: jest.fn(async (_sub: string, id: string) => { released.push(id); }),
    confirm: jest.fn(async () => ({ id: 'hold1', status: 'CONFIRMED', startsAt: new Date(SLOT.startsAt), depositStatus: 'NONE' })),
    depositCheckout: jest.fn(async () => ({ checkoutUrl: 'https://example.test/pay' })),
  };
  const direct = {
    isRemote: jest.fn(() => remote),
    send: jest.fn(async (args: { msg: { templateId: string } }) => {
      sent.push(args.msg.templateId);
      return send(args);
    }),
  };
  const svc = new WhatsAppBookingService(
    prisma as never,
    { onInbound: jest.fn(), send: jest.fn(async () => ({ ok: true })) } as never,
    { isEnabled: jest.fn(async () => true) } as never,
    { hasConsent: jest.fn(async () => false), setConsent: jest.fn() } as never,
    { track: jest.fn() } as never,
    booking as never,
    { join: jest.fn() } as never,
    { assertLive: jest.fn(async () => undefined) } as never,
    { add: jest.fn() } as never,
    { marketOf: jest.fn(async () => 'EG') } as never,
    direct as never,
  );
  return { svc, conv, sent, released, booking, direct };
}

const inbound = { from: PHONE, text: '1', providerRef: 'pref1', logId: 'log1' };

describe('remote WhatsApp booking reply failure', () => {
  it('owner down after a hold restores CHOOSE_SLOT, releases the hold, and does not send generic', async () => {
    const h = harness(async () => ({ ok: false, error: 'OWNER_UNAVAILABLE' }));
    await expect(h.svc.handle(inbound as never)).rejects.toBeInstanceOf(ApiError);
    expect(h.booking.createIntent).toHaveBeenCalledTimes(1);
    expect(h.released).toEqual(['hold1']);
    expect(h.conv.state).toBe('CHOOSE_SLOT');
    expect((h.conv.context as { bookingId?: string }).bookingId).toBeUndefined();
    expect(h.sent.some((id) => id.includes('generic'))).toBe(false);
    expect(h.sent.some((id) => id.includes('held_confirm'))).toBe(true);
  });

  it('retry of the same inbound creates a fresh hold and sends held_confirm again', async () => {
    let fail = true;
    const h = harness(async () => (fail ? { ok: false, error: 'OWNER_UNAVAILABLE' } : { ok: true }));
    await expect(h.svc.handle(inbound as never)).rejects.toMatchObject({ code: 'OWNER_UNAVAILABLE' });
    fail = false;
    await h.svc.handle(inbound as never);
    expect(h.booking.createIntent).toHaveBeenCalledTimes(2);
    expect(h.conv.state).toBe('CONFIRM');
    expect((h.conv.context as { bookingId?: string }).bookingId).toBe('hold1');
    expect(h.sent.filter((id) => id.includes('held_confirm'))).toHaveLength(2);
    expect(h.sent.some((id) => id.includes('generic') || id.includes('invalid'))).toBe(false);
  });

  it('a failed confirmed reply after confirm restores CONFIRM and does not release the confirmed booking', async () => {
    const h = harness(async () => ({ ok: false, error: 'QUEUED' }));
    h.conv.state = 'CONFIRM';
    h.conv.context = { providerId: 'p1', typeId: 't1', doctor: 'D', bookingId: 'hold1', startsAt: SLOT.startsAt };
    await expect(h.svc.handle({ ...inbound, text: 'yes' } as never)).rejects.toMatchObject({ code: 'QUEUED' });
    expect(h.booking.confirm).toHaveBeenCalledTimes(1);
    expect(h.released).toEqual([]);
    expect(h.conv.state).toBe('CONFIRM');
    expect((h.conv.context as { bookingId?: string }).bookingId).toBe('hold1');
  });

  it('ADDRESS_SUPPRESSED is terminal: no 503, no local fallback, state stays CONFIRM', async () => {
    const h = harness(async () => ({ ok: false, error: 'ADDRESS_SUPPRESSED' }));
    await h.svc.handle(inbound as never);
    expect(h.conv.state).toBe('CONFIRM');
    expect(h.released).toEqual([]);
    expect(h.direct.send).toHaveBeenCalledTimes(1);
  });

  it('non-retryable SEND_FAILED does not become an endless 503', async () => {
    const h = harness(async () => ({ ok: false, error: 'SEND_FAILED', retryable: false }));
    await h.svc.handle(inbound as never);
    expect(h.conv.state).toBe('CONFIRM');
  });

  it('retryable SEND_FAILED is 503 and rolls the hold back', async () => {
    const h = harness(async () => ({ ok: false, error: 'SEND_FAILED', retryable: true }));
    await expect(h.svc.handle(inbound as never)).rejects.toMatchObject({ code: 'SEND_FAILED' });
    expect(h.released).toEqual(['hold1']);
    expect(h.conv.state).toBe('CHOOSE_SLOT');
  });

  it('LOCAL still ignores a failed hub result', async () => {
    const h = harness(async () => ({ ok: false, error: 'OWNER_UNAVAILABLE' }), false);
    await h.svc.handle(inbound as never);
    expect(h.conv.state).toBe('CONFIRM');
    expect(h.released).toEqual([]);
  });

  it('an unlisted owner code on held_confirm rolls the hold back and does not send generic', async () => {
    const h = harness(async () => ({ ok: false, error: 'DIRECT_SEND_RETRYABLE_FAILURE' }));
    await expect(h.svc.handle(inbound as never)).rejects.toMatchObject({ code: 'DIRECT_SEND_RETRYABLE_FAILURE' });
    expect(h.released).toEqual(['hold1']);
    expect(h.conv.state).toBe('CHOOSE_SLOT');
    expect(h.sent.some((id) => id.includes('generic'))).toBe(false);
  });

  it('an unlisted owner code on confirmed restores CONFIRM and does not release the confirmed booking', async () => {
    const h = harness(async () => ({ ok: false, error: 'PORT_REJECTED' }));
    h.conv.state = 'CONFIRM';
    h.conv.context = { providerId: 'p1', typeId: 't1', doctor: 'D', bookingId: 'hold1', startsAt: SLOT.startsAt };
    await expect(h.svc.handle({ ...inbound, text: 'yes' } as never)).rejects.toMatchObject({ code: 'PORT_REJECTED' });
    expect(h.booking.confirm).toHaveBeenCalledTimes(1);
    expect(h.released).toEqual([]);
    expect(h.conv.state).toBe('CONFIRM');
    expect(h.sent.some((id) => id.includes('generic'))).toBe(false);
  });

  it('an unlisted owner code stays a 503 when every send fails, and generic is never attempted', async () => {
    const h = harness(async () => ({ ok: false, error: 'FUTURE_OWNER_CODE' }));
    await expect(h.svc.handle(inbound as never)).rejects.toMatchObject({ code: 'FUTURE_OWNER_CODE' });
    expect(h.released).toEqual(['hold1']);
    expect(h.conv.state).toBe('CHOOSE_SLOT');
    expect(h.sent.filter((id) => id.includes('generic'))).toHaveLength(0);
    expect(h.direct.send).toHaveBeenCalledTimes(1);
  });

  it('DIRECT_SEND_NO_ELIGIBLE_CHANNEL is terminal: no 503, no generic, no local fallback', async () => {
    const h = harness(async () => ({ ok: false, error: 'DIRECT_SEND_NO_ELIGIBLE_CHANNEL' }));
    await h.svc.handle(inbound as never);
    expect(h.conv.state).toBe('CONFIRM');
    expect(h.released).toEqual([]);
    expect(h.sent.some((id) => id.includes('generic'))).toBe(false);
    expect(h.direct.send).toHaveBeenCalledTimes(1);
  });
});
