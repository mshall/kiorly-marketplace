/**
 * P12-02-5b F4: the assistant fallback hold composed with the booking machine through `WhatsAppBookingService.handle`.
 * A model outage plus a retryable machine-reply failure must leave the retry able to reply; a second inbound from the same phone must not take the first one's hold.
 * Synthetic numbers and ids only.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { ApiError } from '@kiorly/platform/common/errors';
import { AssistantOrchestrator, AssistantRouter } from '../ai-gateway/ai-gateway-public';
import { emptyContext, type SessionContext } from '../ai-gateway/assistant/assistant.types';
import { WhatsAppBookingService } from './whatsapp-booking.service';

const PHONE = '+201000000004';

type SendArgs = { site: string; msg: { templateId: string } };
type SendResult = { ok: boolean; error?: string; retryable?: boolean };

function harness(send: (args: SendArgs, n: number) => SendResult) {
  const conv: Record<string, unknown> = {
    id: 'c1', phone: PHONE, channel: 'WHATSAPP', state: 'IDLE', context: {},
    locale: 'en', sub: 'sub1', expiresAt: new Date(Date.now() + 3_600_000), lastInboundAt: new Date(),
  };
  const session = { id: 's1', state: 'GREETING', turns: 0, language: 'en' };
  let ctx: SessionContext = emptyContext();
  const sent: SendArgs[] = [];
  const direct = {
    isRemote: jest.fn(() => true),
    send: jest.fn(async (args: SendArgs) => { sent.push(args); return send(args, sent.length); }),
  };
  let steps = 0;
  const models = {
    get: jest.fn(async () => ({
      mode: 'mock',
      name: 'down',
      step: async () => { steps += 1; throw new Error('model down'); },
      lastUsage: () => ({ tokensIn: 0, tokensOut: 0, costMinor: 0 }),
    })),
  };
  const policies = { get: jest.fn(async () => ({ retentionDays: 30, rateLimits: { messagesPerNumberPerHour: 100, globalConcurrency: 10 } })) };
  const audit = { record: jest.fn(async () => undefined) };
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
    assistantSession: {
      findFirst: jest.fn(async () => ({ id: session.id, turns: session.turns, tokenBudgetUsed: 0 })),
      findUnique: jest.fn(async () => ({ ...session, context: structuredClone(ctx) })),
      update: jest.fn(async ({ data }: { data: { state?: string; turns?: number; language?: string; context?: SessionContext } }) => {
        if (data.state) session.state = data.state;
        if (typeof data.turns === 'number') session.turns = data.turns;
        if (data.language) session.language = data.language;
        if (data.context) ctx = structuredClone(data.context);
        return { ...session, context: structuredClone(ctx) };
      }),
    },
  };
  const sessions = {
    load: jest.fn(async () => ({ session: { ...session }, ctx: structuredClone(ctx), created: false, expiredPrevious: null })),
    ctxOf: (row: { context: unknown }) => ({ ...emptyContext(), ...(row.context as SessionContext) }),
    save: jest.fn(async (_id: string, patch: { state?: string; ctx?: SessionContext; turnsIncrement?: boolean; language?: string }) => {
      if (patch.state) session.state = patch.state;
      if (patch.language) session.language = patch.language;
      if (patch.ctx) ctx = structuredClone(patch.ctx);
      if (patch.turnsIncrement) session.turns += 1;
      return { ...session };
    }),
    addTurn: jest.fn(async () => ({ id: 't1' })),
  };
  const cost = { check: jest.fn(async () => ({ ok: true, reservations: [] })), releaseReservations: jest.fn(async () => undefined), record: jest.fn(async () => undefined) };
  const orch = new AssistantOrchestrator(
    prisma as never,
    { adapter: () => ({ mode: 'real' }) } as never,
    sessions as never,
    {} as never,
    { revokeAllPending: jest.fn(async () => undefined), revokeFor: jest.fn(async () => undefined) } as never,
    { isOpen: jest.fn(async () => false) } as never,
    cost as never,
    audit as never,
    policies as never,
    models as never,
    { release: jest.fn(async () => undefined) } as never,
    { track: jest.fn(async () => undefined) } as never,
    direct as never,
    { recordUsage: jest.fn(async () => undefined) } as never,
  );
  const router = new AssistantRouter(
    { evaluate: jest.fn(async () => ({ effective: true })) } as never,
    { hasConsent: jest.fn(async () => true) } as never,
    prisma as never,
    orch,
    cost as never,
    policies as never,
    models as never,
    { perNumber: jest.fn(async () => ({ ok: true })), limiter: { hit: jest.fn(async () => ({ ok: false })) } } as never,
    audit as never,
    sessions as never,
    {} as never,
    { create: jest.fn(async () => null) } as never,
    direct as never,
  );
  const svc = new WhatsAppBookingService(
    prisma as never,
    { onInbound: jest.fn(), send: jest.fn(async () => ({ ok: true })) } as never,
    { isEnabled: jest.fn(async () => true) } as never,
    { hasConsent: jest.fn(async () => false), setConsent: jest.fn() } as never,
    { track: jest.fn() } as never,
    { createIntent: jest.fn(), release: jest.fn(async () => undefined), confirm: jest.fn(), depositCheckout: jest.fn() } as never,
    { join: jest.fn() } as never,
    { assertLive: jest.fn(async () => undefined) } as never,
    { add: jest.fn() } as never,
    { marketOf: jest.fn(async () => 'EG') } as never,
    direct as never,
    undefined,
    router,
  );
  const bookingSends = () => sent.filter((s) => s.site === 'WA_BOOKING_REPLY');
  // The router turns any unexpected throw into DETERMINISTIC; these tests must reach the orchestrator's own fallback, never that catch-all.
  const routerErrors = () => audit.record.mock.calls.filter((c) => (c as unknown[])[0] === 'router_error').length;
  return { svc, conv, sent, bookingSends, routerErrors, steps: () => steps, session: () => session, ctx: () => ctx };
}

const down: SendResult = { ok: false, error: 'OWNER_UNAVAILABLE' };

describe('assistant fallback composed with the booking machine', () => {
  it('model outage then a failed machine reply: the retry enters the model again and replies', async () => {
    let fail = true;
    const h = harness(() => (fail ? down : { ok: true }));
    const inbound = { from: PHONE, text: 'hello', providerRef: 'pref-c1', logId: 'log-c1' };
    await expect(h.svc.handle(inbound as never)).rejects.toBeInstanceOf(ApiError);
    expect(h.steps()).toBe(1);
    expect(h.bookingSends()).toHaveLength(1);
    expect(h.ctx().lastProviderRef).toBeUndefined();
    expect(h.conv.state).toBe('IDLE');
    fail = false;
    await h.svc.handle(inbound as never);
    expect(h.steps()).toBe(2);
    expect(h.bookingSends()).toHaveLength(2);
    expect(h.ctx().lastProviderRef).toBe('pref-c1');
    // A true duplicate after the accepted reply stays deduped and sends nothing.
    await h.svc.handle(inbound as never);
    expect(h.steps()).toBe(2);
    expect(h.bookingSends()).toHaveLength(2);
    expect(h.routerErrors()).toBe(0);
  });

  it('hash window without a provider ref: the retry re-enters and replies instead of a silent duplicate', async () => {
    let fail = true;
    const h = harness(() => (fail ? down : { ok: true }));
    const inbound = { from: PHONE, text: 'hello', logId: 'log-c2' };
    await expect(h.svc.handle(inbound as never)).rejects.toBeInstanceOf(ApiError);
    expect(h.ctx().lastInboundHash).toBeUndefined();
    fail = false;
    await h.svc.handle(inbound as never);
    expect(h.steps()).toBe(2);
    expect(h.bookingSends()).toHaveLength(2);
    expect(h.ctx().lastInboundHash).toBeDefined();
    expect(h.routerErrors()).toBe(0);
  });

  it('two concurrent inbounds from one phone: the first one keeps its own hold and its retry still replies', async () => {
    const h = harness((_args, n) => (n === 1 ? down : { ok: true }));
    const a = { from: PHONE, text: 'hello', providerRef: 'pref-a', logId: 'log-a' };
    const b = { from: PHONE, text: 'hello again', providerRef: 'pref-b', logId: 'log-b' };
    const first = h.svc.handle(a as never);
    const second = h.svc.handle(b as never);
    await expect(first).rejects.toBeInstanceOf(ApiError);
    await second;
    expect(h.bookingSends()).toHaveLength(2);
    expect(h.ctx().lastProviderRef).toBe('pref-b');
    const before = h.bookingSends().length;
    await h.svc.handle(a as never);
    expect(h.steps()).toBe(3);
    expect(h.bookingSends().length).toBe(before + 1);
    expect(h.routerErrors()).toBe(0);
  });
});
