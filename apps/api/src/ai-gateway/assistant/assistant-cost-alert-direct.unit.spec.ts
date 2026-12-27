/**
 * P12-02-5a slice 3, sites 7 and 8: `ai-gateway/assistant/assistant.cost.service.ts` (AI_COST_ALERT) through `DirectSendService` (merged in PR 646).
 * Plan: Clinic `_docs/separation/P12_02_5A_5D_MARKETPLACE_SWAP_PLAN_2026-12-27.md` sections 4.4 and 7.
 * The LOCAL parity oracle is `src/direct-send-local-golden.unit.spec.ts` (unchanged, still green); this file pins the helper wiring and the REMOTE behaviour.
 * FIXTURE_TESTED, synthetic recipients only (example.com, reserved test numbers). Owner side is fakes or the pinned real handler with a fake hub; nothing is sent, nothing is deployed.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SlidingWindowLimiter } from '@kiorly/platform/common/rate-limit';
import { MESSAGING_CHANNELS_DEFAULT, MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { NotifyDirectHandlers } from '@kiorly/platform/service-ports/notify-direct-handlers';
import { PortRegistry } from '@kiorly/platform/service-ports/port-registry';
import {
  MemoryPortStateStore, PortClients, PortError, PortUnavailableError, assertSendDirectInput,
} from '@kiorly/platform/service-ports/service-ports-public';
import { DIRECT_KEY_MAX, DirectSendService, directKey, type DirectSendMessage } from '../../common/ports/direct-send.service';
import { AssistantAudit } from './assistant.audit';
import { alertCopy, type CapAlertKind } from './assistant.cost-alerts';
import { AssistantCostService } from './assistant.cost.service';
import { ASSISTANT_USAGE_STORE } from './assistant-usage-public';
import { marketDate } from './assistant.lexicon';

const REMOTE = { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true' } as NodeJS.ProcessEnv;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:_.-]{7,119}$/;
const EMAIL_A = 'ops@example.com';
const EMAIL_B = 'cfo@example.com';
const PHONE_A = '+201000000001';
const PHONE_B = '+971500000002';
/** 12:00 UTC is the same calendar day in Cairo and UTC; pinned so the day part of a key is deterministic. */
const NOW = new Date('2026-12-27T12:00:00Z');
type Call = [Record<string, unknown>, { idempotencyKey: string; tier?: string; queue?: boolean }];
type Alert = { kind: CapAlertKind; market: string; costMinor: number; capMinor: number };

const alert = (o: Partial<Alert> = {}): Alert => ({ kind: 'WARN', market: 'EG', costMinor: 800_000, capMinor: 1_000_000, ...o });
const copyOf = (o: Alert) => {
  const en = alertCopy({ ...o, locale: 'en' });
  const ar = alertCopy({ ...o, locale: 'ar' });
  const body = `${en.body}\n\n---\n${ar.body}`;
  return { en, body, shortBody: body.slice(0, 900), subject: `${en.subject} | ${ar.subject}` };
};
/** The exact object each site hands to the hub today when LOCAL (golden parity). */
const localMsg = (channel: 'EMAIL' | 'SMS' | 'WHATSAPP', to: string, o: Alert): DirectSendMessage => {
  const c = copyOf(o);
  return channel === 'EMAIL'
    ? { channel: 'EMAIL', to, templateId: c.en.templateId, locale: 'en', subject: c.subject, body: c.body, market: o.market, messageClass: 'SECURITY' }
    : { channel, to, templateId: c.en.templateId, locale: 'en', body: c.shortBody, market: o.market, messageClass: 'SECURITY' };
};
const hp = (s: string) => `h${createHash('sha256').update(s).digest('hex').slice(0, 16)}`;
/** Swap plan section 4.4 key, computed independently of the production helper so a change to either turns this red. */
const expectedKey = (kind: CapAlertKind, market: string, day: string, costMinor: number, channel: string, to: string) =>
  `cost-cap:${kind}:${market}:${day}:${costMinor}:${channel}:${hp(to)}`;
const keyFor = (channel: string, to: string, o: Alert, day = marketDate(NOW)) => expectedKey(o.kind, o.market, day, o.costMinor, channel, to);

const prevE = process.env.COST_CAP_ALERT_EMAILS;
const prevP = process.env.COST_CAP_ALERT_PHONES;
const setRecipients = (emails: string | null, phones: string | null) => {
  if (emails === null) delete process.env.COST_CAP_ALERT_EMAILS; else process.env.COST_CAP_ALERT_EMAILS = emails;
  if (phones === null) delete process.env.COST_CAP_ALERT_PHONES; else process.env.COST_CAP_ALERT_PHONES = phones;
};
const restoreRecipients = () => {
  if (prevE === undefined) delete process.env.COST_CAP_ALERT_EMAILS; else process.env.COST_CAP_ALERT_EMAILS = prevE;
  if (prevP === undefined) delete process.env.COST_CAP_ALERT_PHONES; else process.env.COST_CAP_ALERT_PHONES = prevP;
};
afterEach(() => {
  jest.restoreAllMocks();
  restoreRecipients();
});

const build = (o: {
  env?: NodeJS.ProcessEnv; emails?: string | null; phones?: string | null;
  answer?: (c: Call, n: number) => unknown; hubAnswer?: () => unknown;
} = {}) => {
  setRecipients(o.emails ?? null, o.phones ?? null);
  const hubSent: Record<string, unknown>[] = [];
  const hub = { send: jest.fn(async (m: Record<string, unknown>) => { hubSent.push(m); return o.hubAnswer ? o.hubAnswer() : { ok: true }; }), channelMode: () => 'mock' };
  const calls: Call[] = [];
  let n = 0;
  const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => {
    calls.push([input, opts]);
    n++;
    if (o.answer) return o.answer([input, opts], n);
    const channel = (input.targets as { channel: string }[])[0]!.channel;
    return { outcome: 'SENT', channel, messageLogId: `ml_${n}`, retryable: false, invalidToken: false };
  });
  const direct = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
  direct.env = o.env ?? {};
  const audit = { record: jest.fn(async () => undefined) };
  const svc = new AssistantCostService({} as never, audit as never, hub as never, direct);
  const notify = (a: Alert & { now?: Date }) => (svc as unknown as { notify: (x: unknown) => Promise<void> }).notify({ ...a, now: a.now ?? NOW });
  return { svc, audit, direct, hub, hubSent, calls, sendDirect, notify };
};

describe('LOCAL through the helper is the hub, unchanged (flag off, false, or purpose forced local)', () => {
  const cases: [string, NodeJS.ProcessEnv][] = [
    ['flag unset', {}],
    ['flag false', { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'false' }],
    ['purpose forced local', { ...REMOTE, SEPARATION_NOTIFY_SENDDIRECT_LOCAL_PURPOSES: 'AI_COST_ALERT' }],
  ];
  it.each(cases)('%s: the hub receives exactly the three objects built today, no port call', async (_name, env) => {
    const h = build({ env, emails: EMAIL_A, phones: PHONE_A });
    const a = alert();
    await h.notify(a);
    expect(h.sendDirect).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(0);
    expect(h.hub.send).toHaveBeenCalledTimes(3);
    expect(h.hubSent).toEqual([localMsg('EMAIL', EMAIL_A, a), localMsg('SMS', PHONE_A, a), localMsg('WHATSAPP', PHONE_A, a)]);
  });
  it('a throwing hub is logged per job and never rejects; the port is untouched', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = build({ env: {}, emails: EMAIL_A, phones: PHONE_A, hubAnswer: () => { throw new Error('provider down'); } });
    await expect(h.notify(alert())).resolves.toBeUndefined();
    expect(h.hub.send).toHaveBeenCalledTimes(3);
    expect(h.sendDirect).not.toHaveBeenCalled();
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('cost-cap email failed: provider down');
    expect(lines).toContain('cost-cap SMS failed: provider down');
    expect(lines).toContain('cost-cap WHATSAPP failed: provider down');
  });
});

describe('REMOTE: the built input is accepted by the owner contract; the fixed SECURITY class is omitted; the hub is never called', () => {
  it('WARN to one e-mail and one phone: EMAIL, SMS, WHATSAPP in that order; explicit targets; hours4 tier', async () => {
    const h = build({ env: REMOTE, emails: EMAIL_A, phones: PHONE_A });
    const a = alert();
    const c = copyOf(a);
    await h.notify(a);
    expect(h.hub.send).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(3);
    const [emailCall, smsCall, waCall] = h.calls;
    expect(emailCall![0]).toMatchObject({
      purpose: 'AI_COST_ALERT', templateId: c.en.templateId, locale: 'en', market: 'EG', subject: c.subject, body: c.body,
      targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: EMAIL_A }], issuedAt: expect.any(String),
    });
    expect(smsCall![0]).toMatchObject({
      purpose: 'AI_COST_ALERT', templateId: c.en.templateId, locale: 'en', market: 'EG', body: c.shortBody,
      targets: [{ channel: 'SMS', kind: 'PHONE_E164', value: PHONE_A }], issuedAt: expect.any(String),
    });
    expect(waCall![0]).toMatchObject({
      purpose: 'AI_COST_ALERT', templateId: c.en.templateId, locale: 'en', market: 'EG', body: c.shortBody,
      targets: [{ channel: 'WHATSAPP', kind: 'PHONE_E164', value: PHONE_A }], issuedAt: expect.any(String),
    });
    expect(emailCall![0]).not.toHaveProperty('messageClass'); // fixed SECURITY: sending it as a field would be a 400
    expect(smsCall![0]).not.toHaveProperty('subject'); // SMS and WhatsApp never had a subject
    expect(waCall![0]).not.toHaveProperty('subject');
    for (const [i, [input, opts]] of h.calls.entries()) {
      expect(() => assertSendDirectInput(input)).not.toThrow();
      expect(input).not.toHaveProperty('messageClass');
      expect(input).not.toHaveProperty('recipient');
      expect(input).not.toHaveProperty('variables');
      expect(input).not.toHaveProperty('data');
      expect(typeof input.issuedAt).toBe('string');
      expect(opts).toEqual({ idempotencyKey: expect.any(String), tier: 'hours4' });
      expect(opts).not.toHaveProperty('queue');
      expect(Object.keys(input).sort()).toEqual(i === 0
        ? ['body', 'issuedAt', 'locale', 'market', 'purpose', 'subject', 'targets', 'templateId']
        : ['body', 'issuedAt', 'locale', 'market', 'purpose', 'targets', 'templateId']);
    }
  });
  it('TRIPPED uses the tripped template: one call per address; several addresses get their own calls', async () => {
    const h = build({ env: REMOTE, emails: `${EMAIL_A},${EMAIL_B}`, phones: `${PHONE_A},${PHONE_B}` });
    const a = alert({ kind: 'TRIPPED', costMinor: 1_000_000 });
    await h.notify(a);
    expect(h.hub.send).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(6);
    expect(h.calls.map(([i]) => (i.targets as { channel: string; value: string }[])[0]!.channel)).toEqual(['EMAIL', 'EMAIL', 'SMS', 'WHATSAPP', 'SMS', 'WHATSAPP']);
    expect(h.calls.map(([i]) => (i.targets as { value: string }[])[0]!.value)).toEqual([EMAIL_A, EMAIL_B, PHONE_A, PHONE_A, PHONE_B, PHONE_B]);
    for (const [input] of h.calls) {
      expect(() => assertSendDirectInput(input)).not.toThrow();
      expect(input).toMatchObject({ purpose: 'AI_COST_ALERT', templateId: 'ops.cost_cap.tripped', locale: 'en', market: 'EG' });
      expect(input).not.toHaveProperty('messageClass');
    }
  });
});

describe('REMOTE under the real default failover order (BC-1, F-1): a sole SECURITY e-mail target is attempted once', () => {
  it('the default SECURITY order omits EMAIL (premise); with the real NotifyDirectHandlers every cost-cap alert sends exactly once', async () => {
    expect(MESSAGING_CHANNELS_DEFAULT().failoverOrder!.SECURITY).toEqual(['SMS', 'WHATSAPP']);
    expect(MESSAGING_CHANNELS_DEFAULT().failoverOrder!.SECURITY).not.toContain('EMAIL');
    const ownerSent: Record<string, unknown>[] = [];
    const ownerHub = { config: async () => MESSAGING_CHANNELS_DEFAULT(), send: jest.fn(async (m: Record<string, unknown>) => { ownerSent.push(m); return { ok: true, id: `ml_owner_${ownerSent.length}`, retryable: false }; }) };
    const registry = new PortRegistry();
    new NotifyDirectHandlers(registry, ownerHub as never, undefined, new SlidingWindowLimiter(), { SEPARATION_PORT_NOTIFY_SENDDIRECT_SERVE: 'true' }).onModuleInit();
    const calls: Call[] = [];
    const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => {
      calls.push([input, opts]);
      return registry.get('notify' as never, 'sendDirect')(input as never, { port: 'notify', op: 'sendDirect', remote: true, caller: 'marketplace', receivedAtMs: Date.now(), deadlineAtMs: Date.now() + 6000 } as never);
    });
    const hub = { send: jest.fn(async () => ({ ok: true })), channelMode: () => 'mock' };
    const direct = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
    direct.env = REMOTE;
    setRecipients(EMAIL_A, PHONE_A);
    const svc = new AssistantCostService({} as never, { record: async () => undefined } as never, hub as never, direct);
    const a = alert({ kind: 'TRIPPED', costMinor: 1_000_000 });
    await (svc as unknown as { notify: (o: unknown) => Promise<void> }).notify({ ...a, now: NOW });
    expect(hub.send).not.toHaveBeenCalled();
    expect(calls).toHaveLength(3);
    expect(ownerHub.send).toHaveBeenCalledTimes(3);
    expect(ownerSent.map((m) => [m.channel, m.to, m.messageClass])).toEqual([['EMAIL', EMAIL_A, 'SECURITY'], ['SMS', PHONE_A, 'SECURITY'], ['WHATSAPP', PHONE_A, 'SECURITY']]);
    const c = copyOf(a);
    for (const m of ownerSent) expect(m).toMatchObject({ templateId: 'ops.cost_cap.tripped', locale: 'en', market: 'EG' });
    expect(ownerSent[0]).toMatchObject({ subject: c.subject, body: c.body });
    expect(ownerSent[1]).toMatchObject({ body: c.shortBody });
    expect(ownerSent[2]).toMatchObject({ body: c.shortBody });
  });
});

describe('REMOTE: idempotency key = cost-cap:{kind}:{market}:{day}:{costMinor}:{channel}:h{sha256(address)[0..16]}', () => {
  it('one key per recipient and channel; deterministic on retry; WARN vs TRIPPED vs a second trip at a new cost are different', async () => {
    const day = marketDate(NOW);
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(directKey('cost-cap', 'WARN', 'EG', day, '800000', 'EMAIL', EMAIL_A)).toBe(expectedKey('WARN', 'EG', day, 800_000, 'EMAIL', EMAIL_A));
    const run = async (a: Alert) => {
      const h = build({ env: REMOTE, emails: `${EMAIL_A},${EMAIL_B}`, phones: `${PHONE_A},${PHONE_B}` });
      await h.notify({ ...a, now: NOW });
      return h.calls.map(([, o]) => o.idempotencyKey);
    };
    const warn = await run(alert({ kind: 'WARN', costMinor: 800_000 }));
    expect(warn).toEqual([
      keyFor('EMAIL', EMAIL_A, alert()), keyFor('EMAIL', EMAIL_B, alert()),
      keyFor('SMS', PHONE_A, alert()), keyFor('WHATSAPP', PHONE_A, alert()),
      keyFor('SMS', PHONE_B, alert()), keyFor('WHATSAPP', PHONE_B, alert()),
    ]);
    expect(new Set(warn).size).toBe(6);
    for (const k of warn) {
      expect(k).toMatch(KEY_RE);
      expect(k.length).toBeLessThanOrEqual(DIRECT_KEY_MAX);
      expect(k).not.toContain('example.com');
      expect(k).not.toContain('+201');
      expect(k).not.toContain('+971');
    }
    expect(await run(alert())).toEqual(warn); // same logical event -> same keys (a retry or re-run replays, never a second send)
    const tripped1 = await run(alert({ kind: 'TRIPPED', costMinor: 1_000_000 }));
    const tripped2 = await run(alert({ kind: 'TRIPPED', costMinor: 1_250_000 })); // reset, then a second trip the same day at a new cost
    expect(tripped1[0]).toBe(keyFor('EMAIL', EMAIL_A, { ...alert(), kind: 'TRIPPED', costMinor: 1_000_000 }, day));
    expect(tripped2[0]).toBe(keyFor('EMAIL', EMAIL_A, { ...alert(), kind: 'TRIPPED', costMinor: 1_250_000 }, day));
    expect(tripped1[0]).not.toBe(tripped2[0]);
    expect(tripped1[0]).not.toBe(warn[0]);
    expect(new Set([...warn, ...tripped1, ...tripped2]).size).toBe(18);
  });
  it('a different market or day is a different key', async () => {
    const day = marketDate(NOW);
    const nextDay = new Date(NOW.getTime() + 24 * 3_600_000);
    const k1 = directKey('cost-cap', 'WARN', 'EG', day, '800000', 'EMAIL', EMAIL_A);
    expect(directKey('cost-cap', 'WARN', 'SA', day, '800000', 'EMAIL', EMAIL_A)).not.toBe(k1);
    expect(directKey('cost-cap', 'WARN', 'EG', marketDate(nextDay), '800000', 'EMAIL', EMAIL_A)).not.toBe(k1);
    expect(marketDate(nextDay)).not.toBe(day);
  });
});

describe('REMOTE: owner answers never throw and never fall back to the hub', () => {
  const cases: [string, () => unknown, string | null][] = [
    ['SENT', () => ({ outcome: 'SENT', channel: 'EMAIL', messageLogId: 'ml_1', retryable: false, invalidToken: false }), null],
    ['ACCEPTED', () => ({ outcome: 'ACCEPTED', channel: 'EMAIL', messageLogId: null, retryable: false, invalidToken: false }), null],
    ['SUPPRESSED', () => ({ outcome: 'SUPPRESSED', channel: 'EMAIL', messageLogId: null, retryable: false, invalidToken: false }), 'cost-cap email not sent: ADDRESS_SUPPRESSED'],
    ['FAILED not retryable', () => ({ outcome: 'FAILED', channel: 'EMAIL', messageLogId: 'ml_f', retryable: false, invalidToken: false }), 'cost-cap email not sent: SEND_FAILED'],
    ['queued (owner down, durable)', () => ({ queued: true, reason: 'PORT_NETWORK' }), 'cost-cap email not sent: QUEUED'],
    ['owner unavailable thrown', () => { throw new PortUnavailableError('PORT_CIRCUIT_OPEN'); }, 'cost-cap email not sent: OWNER_UNAVAILABLE'],
    ['caller refused', () => { throw new PortError(403, 'DIRECT_SEND_CALLER_NOT_ALLOWED'); }, 'cost-cap email not sent: DIRECT_SEND_CALLER_NOT_ALLOWED'],
    ['op not wired', () => { throw new PortError(501, 'PORT_OP_NOT_WIRED'); }, 'cost-cap email not sent: PORT_OP_NOT_WIRED'],
  ];
  it.each(cases)('%s', async (_name, answer, warning) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = build({ env: REMOTE, emails: EMAIL_A, answer: answer as never });
    await expect(h.notify(alert())).resolves.toBeUndefined();
    expect(h.hub.send).not.toHaveBeenCalled();
    expect(h.sendDirect).toHaveBeenCalledTimes(1);
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    if (warning) expect(lines).toContain(warning);
    for (const s of [EMAIL_A, 'Kiorly alert', 'daily cost cap']) expect(lines).not.toContain(s);
  });
});

describe('REMOTE with the real PortClients: owner down queues every job in the hours4 tier by key; no throw, bounded path time, hub untouched', () => {
  it('three durable hours4 rows (EMAIL, SMS, WHATSAPP) with the expected keys; notify resolves within the budget; logs codes only', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    setRecipients(EMAIL_A, PHONE_A);
    const hub = { send: jest.fn(), channelMode: () => 'mock' };
    const enqueue = jest.fn(async (_p: unknown, _i: unknown) => undefined);
    const transport = { call: jest.fn(async () => { throw new PortUnavailableError('PORT_NETWORK'); }) };
    const ports = new PortClients({ get: () => async () => ({}) } as never, new MemoryPortStateStore() as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
    ports.env = REMOTE;
    const direct = new DirectSendService(hub as never, ports as never);
    direct.env = REMOTE;
    const svc = new AssistantCostService({} as never, { record: async () => undefined } as never, hub as never, direct);
    const a = alert();
    const keys = [keyFor('EMAIL', EMAIL_A, a), keyFor('SMS', PHONE_A, a), keyFor('WHATSAPP', PHONE_A, a)];
    const t0 = Date.now();
    await expect((svc as unknown as { notify: (o: unknown) => Promise<void> }).notify({ ...a, now: NOW })).resolves.toBeUndefined();
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(3000);
    expect(hub.send).not.toHaveBeenCalled();
    expect(transport.call).toHaveBeenCalledTimes(3);
    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(enqueue.mock.calls.map((c) => (c[1] as { aggregateId: string }).aggregateId)).toEqual(keys);
    for (const [i, c] of enqueue.mock.calls.entries()) {
      expect(c[1]).toMatchObject({ type: 'svc.port.notify.sendDirect:hours4', dedupeKey: `svc.port:notify.sendDirect:${keys[i]}` });
    }
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    for (const label of ['email', 'SMS', 'WHATSAPP']) expect(lines).toContain(`cost-cap ${label} not sent: QUEUED`);
    for (const s of [EMAIL_A, PHONE_A, 'Kiorly alert']) expect(lines).not.toContain(s);
  });
});

describe('no recipient, body or key ever appears in a log line', () => {
  it('a refusing owner logs purpose and code only; addresses, numbers and alert copy never appear', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const h = build({ env: REMOTE, emails: EMAIL_A, phones: PHONE_A, answer: () => { throw new PortError(403, 'DIRECT_SEND_CALLER_NOT_ALLOWED'); } });
    await h.notify(alert());
    const lines = warn.mock.calls.map((c) => c.map((x) => String(x)).join(' ')).join('\n');
    expect(lines).toContain('purpose=AI_COST_ALERT');
    expect(lines).toContain('DIRECT_SEND_CALLER_NOT_ALLOWED');
    for (const s of [EMAIL_A, PHONE_A, 'Kiorly alert', 'daily cost cap', 'cost-cap:WARN:EG']) expect(lines).not.toContain(s);
  });
});

describe('record() reaches the helper with the crossing kind and cost; audit, breaker update and return shape unchanged', () => {
  const policy = { budgets: { costPerMarketDayMinor: 1_000_000, costPerTenantDayMinor: 0, costPerFeatureDayMinor: 0, costPerAgentDayMinor: 0 } } as never;
  const buildRec = (beforeMinor: number, afterMinor: number) => {
    const audit = { record: jest.fn(async (..._a: unknown[]) => undefined) };
    const prisma = {
      assistantSession: { update: jest.fn(async (..._a: unknown[]) => ({})) },
    };
    // AssistantUsageDaily is MARKETPLACE-owned (CP-16a): the service reaches it only through the owner port, resolved from the module graph.
    const usage = {
      find: jest.fn(async (..._a: unknown[]) => ({ costMinor: beforeMinor, breakerTripped: false })),
      add: jest.fn(async (..._a: unknown[]) => ({ costMinor: afterMinor, breakerTripped: false })),
      setBreaker: jest.fn(async (..._a: unknown[]) => undefined),
      recent: jest.fn(async (..._a: unknown[]) => []),
    };
    const moduleRef = { get: jest.fn((token: unknown) => (token === ASSISTANT_USAGE_STORE ? usage : undefined)) };
    const hub = { send: jest.fn(), channelMode: () => 'mock' };
    const calls: Call[] = [];
    const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => {
      calls.push([input, opts]);
      return { outcome: 'SENT', channel: (input.targets as { channel: string }[])[0]!.channel, messageLogId: 'ml_rec', retryable: false, invalidToken: false };
    });
    const direct = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
    direct.env = REMOTE;
    const svc = new AssistantCostService(prisma as never, audit as never, hub as never, direct, moduleRef as never);
    return { svc, audit, prisma, usage, hub, calls };
  };
  const rec = (svc: AssistantCostService) => svc.record({ market: 'EG', sessionId: 's1', tokens: 10, costMinor: 100_000, newConversation: false, policy, now: NOW });

  it('WARN: one alert per recipient and channel with the crossed cost (800000) in the key; audit line and return unchanged', async () => {
    setRecipients(EMAIL_A, PHONE_A);
    const s = buildRec(700_000, 800_000);
    const r = await rec(s.svc);
    expect(r).toEqual({ tripped: false, warned: true });
    expect(s.hub.send).not.toHaveBeenCalled();
    expect(s.audit.record).toHaveBeenCalledWith('budget_cap_warn', null, expect.objectContaining({ kind: 'AssistantBudgetCapWarn', market: 'EG', costMinor: 800_000, capMinor: 1_000_000 }));
    expect(s.calls).toHaveLength(3);
    const a = alert({ kind: 'WARN', costMinor: 800_000 });
    expect(s.calls.map(([, o]) => o.idempotencyKey)).toEqual([keyFor('EMAIL', EMAIL_A, a), keyFor('SMS', PHONE_A, a), keyFor('WHATSAPP', PHONE_A, a)]);
    for (const [input, opts] of s.calls) { expect(() => assertSendDirectInput(input)).not.toThrow(); expect(opts.tier).toBe('hours4'); }
  });

  it('TRIPPED: keys carry TRIPPED and the cost at the crossing (1000000); the breaker update, audit line and return are unchanged', async () => {
    setRecipients(EMAIL_A, PHONE_A);
    const s = buildRec(900_000, 1_000_000);
    const r = await rec(s.svc);
    expect(r).toEqual({ tripped: true, warned: false });
    expect(s.hub.send).not.toHaveBeenCalled();
    expect(s.usage.setBreaker).toHaveBeenCalledWith(s.svc.dayKey(NOW), 'EG', true);
    expect(s.prisma).not.toHaveProperty('assistantUsageDaily'); // no Prisma delegate for the table is reachable from the service
    expect(s.audit.record).toHaveBeenCalledWith('budget_breaker_tripped', null, expect.objectContaining({ kind: 'AssistantBudgetBreakerTripped', market: 'EG', costMinor: 1_000_000, breaker: true, capMinor: 1_000_000 }));
    const a = alert({ kind: 'TRIPPED', costMinor: 1_000_000 });
    expect(s.calls.map(([, o]) => o.idempotencyKey)).toEqual([keyFor('EMAIL', EMAIL_A, a), keyFor('SMS', PHONE_A, a), keyFor('WHATSAPP', PHONE_A, a)]);
  });
});

describe('DI: the assistant module provides DirectSendService (PortClients resolved lazily from the container)', () => {
  const FLAG = 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE';
  let prev: string | undefined;
  beforeEach(() => { prev = process.env[FLAG]; process.env[FLAG] = 'true'; });
  afterEach(() => { if (prev === undefined) delete process.env[FLAG]; else process.env[FLAG] = prev; });

  it('AssistantModule lists DirectSendService as a provider and does not import ServicePortsModule', () => {
    const src = readFileSync(resolve(__dirname, 'assistant.module.ts'), 'utf8');
    expect(src).toMatch(/providers:\s*\[[^\]]*\bDirectSendService\b[^\]]*\]/);
    expect(src).not.toMatch(/ServicePortsModule/);
  });

  it('boots without ServicePortsModule in the feature module; the real module graph crosses to notify.sendDirect and never the hub', async () => {
    const hub = { send: jest.fn(async () => ({ ok: true })), channelMode: () => 'mock' };
    const calls: Call[] = [];
    const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => {
      calls.push([input, opts]);
      return { outcome: 'SENT', channel: (input.targets as { channel: string }[])[0]!.channel, messageLogId: 'ml_di', retryable: false, invalidToken: false };
    });
    const fakePorts = { get: () => ({ sendDirect }) };
    @Module({ providers: [{ provide: PortClients, useValue: fakePorts }], exports: [PortClients] })
    class PortsHost {}
    @Module({ providers: [
      DirectSendService, AssistantCostService,
      { provide: MessagingHub, useValue: hub }, { provide: PrismaService, useValue: {} }, { provide: AssistantAudit, useValue: { record: async () => undefined } },
    ] })
    class CostLike {}
    const mod = await Test.createTestingModule({ imports: [PortsHost, CostLike] }).compile();
    await mod.init();
    try {
      const direct = mod.get(DirectSendService);
      expect(direct.isRemote('AI_COST_ALERT')).toBe(true);
      const svc = mod.get(AssistantCostService);
      setRecipients(EMAIL_A, PHONE_A);
      await (svc as unknown as { notify: (o: unknown) => Promise<void> }).notify({ ...alert(), now: NOW });
      expect(hub.send).not.toHaveBeenCalled();
      expect(calls).toHaveLength(3);
      expect(calls.map(([, o]) => o.idempotencyKey.split(':')[0])).toEqual(['cost-cap', 'cost-cap', 'cost-cap']);
      for (const [input] of calls) expect(() => assertSendDirectInput(input)).not.toThrow();
    } finally { await mod.close(); }
  });

  it('without any PortClients in the container (the monolith) a REMOTE flag is a typed refusal per job, never a hub call; notify still resolves', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const hub = { send: jest.fn(async () => ({ ok: true })), channelMode: () => 'mock' };
    setRecipients(EMAIL_A, PHONE_A);
    const svc = new AssistantCostService({} as never, { record: async () => undefined } as never, hub as never);
    await expect((svc as unknown as { notify: (o: unknown) => Promise<void> }).notify({ ...alert(), now: NOW })).resolves.toBeUndefined();
    expect(hub.send).not.toHaveBeenCalled();
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('cost-cap email not sent: DIRECT_SEND_NOT_CONFIGURED');
    expect(lines).toContain('cost-cap SMS not sent: DIRECT_SEND_NOT_CONFIGURED');
    expect(lines).toContain('cost-cap WHATSAPP not sent: DIRECT_SEND_NOT_CONFIGURED');
  });
});
