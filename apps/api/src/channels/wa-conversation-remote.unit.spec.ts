/**
 * P12-02-5b fixture tests. Synthetic numbers only. Flag default OFF. Owner down is 503 with no local hub.receive.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { signWebhook } from '@kiorly/contracts';
import { PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { DirectSendService } from '../common/ports/direct-send.service';
import { WaConversationRemote } from './wa-conversation-remote';

const PHONE = '+201000000001';
const flagsOn = {
  WA_CONVERSATION_REMOTE: 'true',
  SEPARATION_PORT_NOTIFY_RECEIVEINBOUND_REMOTE: 'true',
  SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true',
} as NodeJS.ProcessEnv;

function marker() {
  const rows = new Map<string, { state: string; logId?: string; expiresAt: number }>();
  return {
    rows,
    claim: jest.fn(async (k: string) => {
      const cur = rows.get(k);
      if (cur?.state === 'DONE') return { state: 'DONE', logId: cur.logId };
      if (cur?.state === 'CLAIMED') return { state: 'IN_PROGRESS', expiresAt: cur.expiresAt };
      rows.set(k, { state: 'CLAIMED', expiresAt: Date.now() + 120_000 });
      return { state: 'CLAIMED' };
    }),
    done: jest.fn(async (k: string, logId: string) => { rows.set(k, { state: 'DONE', logId, expiresAt: Date.now() + 1000 }); }),
    release: jest.fn(async (k: string) => { rows.delete(k); }),
  };
}

describe('conversational send stays LOCAL unless WA_CONVERSATION_REMOTE', () => {
  it('sendDirect remote alone does not move WA_BOOKING_REPLY or AI_ASSISTANT_REPLY', async () => {
    const hub = { send: jest.fn(async (_m: unknown) => ({ ok: true })) };
    const sendDirect = jest.fn(async () => ({ outcome: 'SENT' }));
    const svc = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
    svc.env = { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true' };
    const msg = { channel: 'WHATSAPP' as const, to: PHONE, templateId: 'wa_hi', locale: 'en', body: 'hello', conversational: true };
    await svc.send({ site: 'WA_BOOKING_REPLY', key: 'wa-book:c1:hi:hello', queue: false, msg });
    expect(hub.send.mock.calls[0]![0]).toBe(msg);
    expect(sendDirect).not.toHaveBeenCalled();
    expect(svc.isRemote('WA_BOOKING_REPLY')).toBe(false);
    expect(svc.isRemote('AI_ASSISTANT_REPLY')).toBe(false);
    expect(svc.isRemote('AVAILABILITY_NOTICE')).toBe(true);
  });

  it('both flags on: conversational reply crosses with queue false and the same object stays local when WA is off', async () => {
    const hub = { send: jest.fn(async (_m: unknown) => ({ ok: true })) };
    const sendDirect = jest.fn(async (_i: unknown, _o: unknown) => ({ outcome: 'SENT', messageLogId: 'ml_9' }));
    const svc = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
    svc.env = flagsOn;
    const msg = { channel: 'WHATSAPP' as const, to: PHONE, templateId: 'wa_hi', locale: 'ar', body: 'مرحبا', conversational: true };
    const r = await svc.send({ site: 'AI_ASSISTANT_REPLY', key: 'wa-asst:c1:1:hi', queue: false, msg });
    expect(r).toEqual({ ok: true, id: 'ml_9' });
    expect(hub.send).not.toHaveBeenCalled();
    expect(sendDirect.mock.calls[0]![1]).toEqual({ idempotencyKey: 'wa-asst:c1:1:hi', queue: false });
    const input = sendDirect.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toMatchObject({ purpose: 'AI_ASSISTANT_REPLY', body: 'مرحبا' });
    expect(input).not.toHaveProperty('conversational');
  });

  it('owner down on a conversational reply is OWNER_UNAVAILABLE and never a local hub send', async () => {
    const hub = { send: jest.fn(async (_m: unknown) => ({ ok: true })) };
    const sendDirect = jest.fn(async (_i: unknown, _o: unknown) => { throw new PortUnavailableError('PORT_NETWORK'); });
    const svc = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
    svc.env = flagsOn;
    const r = await svc.send({ site: 'WA_BOOKING_REPLY', key: 'wa-book:c1:hi:hello', queue: false, msg: { channel: 'WHATSAPP', to: PHONE, templateId: 't', locale: 'en', body: 'hello', conversational: true } });
    expect(r).toEqual({ ok: false, error: 'OWNER_UNAVAILABLE' });
    expect(hub.send).not.toHaveBeenCalled();
  });
});

describe('feeder and relay', () => {
  const build = (receive: () => unknown) => {
    const handle = jest.fn(async (_m: unknown) => undefined);
    const receiveInbound = jest.fn(async (_i: unknown, _o: unknown) => receive());
    const prisma = { kvState: { create: jest.fn(async (_d: unknown) => ({})) } };
    const svc = new WaConversationRemote(prisma as never, { handle } as never);
    svc.env = flagsOn;
    svc.markers = marker() as never;
    svc.ports = { get: () => ({ receiveInbound }) } as never;
    return { svc, handle, receiveInbound, prisma };
  };

  it('first delivery claims, calls receiveInbound without a caller time, runs the handler, and marks DONE', async () => {
    const { svc, handle, receiveInbound } = build(() => ({ logId: 'ml_in_1', duplicate: false, stopHandled: false }));
    const r = await svc.acceptFeeder({ from: PHONE, text: 'hi', providerMessageId: 'wamid.SYN1' });
    expect(r).toEqual({ inboundId: 'ml_in_1' });
    expect(receiveInbound.mock.calls[0]![0]).toEqual({ channel: 'WHATSAPP', from: PHONE, text: 'hi', providerRef: 'wamid.SYN1' });
    expect(receiveInbound.mock.calls[0]![0]).not.toHaveProperty('receivedAt');
    expect(handle).toHaveBeenCalledTimes(1);
    const again = await svc.acceptFeeder({ from: PHONE, text: 'hi', providerMessageId: 'wamid.SYN1' });
    expect(again).toEqual({ inboundId: 'ml_in_1' });
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('STOP skips the booking handler; owner down releases the marker and does not call the handler', async () => {
    const stop = build(() => ({ logId: 'ml_stop', duplicate: false, stopHandled: true }));
    await stop.svc.acceptFeeder({ from: PHONE, text: 'STOP', providerMessageId: 'wamid.STOP1' });
    expect(stop.handle).not.toHaveBeenCalled();

    const down = build(() => { throw new PortUnavailableError('PORT_5XX'); });
    await expect(down.svc.acceptFeeder({ from: PHONE, text: 'hi', providerMessageId: 'wamid.DOWN1' })).rejects.toMatchObject({ status: 503 });
    expect(down.handle).not.toHaveBeenCalled();
    expect(down.svc.markers!.release).toHaveBeenCalled();
  });

  it('relay fails closed without a secret, rejects a bad signature, and a duplicate event does not run the handler twice', async () => {
    const { svc, handle } = build(() => ({ logId: 'x', duplicate: false, stopHandled: false }));
    svc.env = { ...flagsOn };
    await expect(svc.acceptRelay({ rawBody: Buffer.from('{}'), headers: {}, ip: '127.0.0.1' })).rejects.toMatchObject({ status: 503 });

    const secret = 'relay-secret-fixture-0123456789';
    svc.env = { ...flagsOn, COMMS_CALLBACK_SECRET: secret };
    const body = JSON.stringify({ eventId: 'inbound:wamid.SYN1', type: 'MessagingInboundReceived', data: { logId: 'ml_r1', channel: 'WHATSAPP', from: PHONE, text: 'hi', providerRef: 'wamid.SYN1' } });
    const signed = signWebhook({ secret, body, eventType: 'MessagingInboundReceived', eventId: 'inbound:wamid.SYN1' });
    const headers = { ...signed.headers, 'x-kiorly-event-id': 'inbound:wamid.SYN1' };
    const badHeaders: Record<string, string> = { ...headers };
    for (const k of Object.keys(badHeaders)) if (k.toLowerCase() === 'x-kiorly-signature') badHeaders[k] = 'sha256=00';
    const bad = await svc.acceptRelay({ rawBody: Buffer.from(body), headers: badHeaders, ip: '127.0.0.1' }).catch((e) => e);
    expect(bad.getStatus()).toBe(401);
    expect(handle).not.toHaveBeenCalled();

    const ok = await svc.acceptRelay({ rawBody: Buffer.from(body), headers, ip: '127.0.0.1' });
    expect(ok).toEqual({ inboundId: 'ml_r1' });
    expect(handle).toHaveBeenCalledTimes(1);
    (svc as unknown as { prisma: unknown }).prisma = { kvState: { create: jest.fn(async (_d: unknown) => { const e = new Error('dup') as Error & { code: string }; e.code = 'P2002'; throw e; }) } };
    const dup = await svc.acceptRelay({ rawBody: Buffer.from(body), headers, ip: '127.0.0.1' });
    expect(dup).toEqual({ inboundId: 'ml_r1' });
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('flag OFF hides the relay', async () => {
    const { svc } = build(() => ({}));
    svc.env = {};
    await expect(svc.acceptRelay({ rawBody: Buffer.from('{}'), headers: {}, ip: '1.1.1.1' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('scanner shape', () => {
  it('booking and assistant sites do not call hub.send directly', () => {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    for (const f of ['whatsapp-booking.service.ts', '../ai-gateway/assistant/assistant.router.ts', '../ai-gateway/assistant/assistant.orchestrator.ts']) {
      const text = readFileSync(join(__dirname, f), 'utf8');
      expect(text).not.toMatch(/hub\.send\(/);
    }
  });
});
