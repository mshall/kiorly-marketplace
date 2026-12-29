/**
 * AH-C2 P12-02-5d: `partner-leads/lead-alerts.service.ts` `OPS_LEAD_ALERT` through `DirectSendService` (PR 646).
 * Plan: Clinic `_docs/separation/P12_02_5A_5D_MARKETPLACE_SWAP_PLAN_2026-12-27.md` sections 4.5 and 7.
 * FIXTURE_TESTED: synthetic staff, lead and addresses only (example.com / reserved +201... numbers / fake tokens).
 * The owner is a fake (fake port client, or the real `PortClients` with a fake transport and an enqueue spy); nothing is sent and nothing is deployed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { cfg } from '@kiorly/platform/common/config';
import { marketOffsetMinutes } from '@kiorly/platform/common/market-time';
import { createPlatformNotifier } from '@kiorly/platform/engagement/engagement-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { MemoryPortStateStore, PortClients, PortUnavailableError, assertSendDirectInput } from '@kiorly/platform/service-ports/service-ports-public';
import { DIRECT_KEY_MAX, DirectSendService } from '../common/ports/direct-send.service';
import { LeadAlertsService } from './lead-alerts.service';
import { CommsDeviceRegistry } from '../common/ports/comms-device-registry';

const REMOTE = { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true' } as NodeJS.ProcessEnv;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:_.-]{7,119}$/;
const SUB = 'ops_alert_sa';
const LEAD_ID = 'lead_1';
const ORG = 'Alert Lab One';
const BODY = {
  en: `New Kiorly partner lead: ${ORG} (Lab). Open Ops > Partner leads.`,
  ar: `عميل شريك جديد على كيورلي: ${ORG} (معمل). افتح العمليات > العملاء المحتملون.`,
} as const;

type Channel = 'EMAIL' | 'WHATSAPP' | 'PUSH';
const CHANNELS: Channel[] = ['EMAIL', 'WHATSAPP', 'PUSH'];
interface Staff { sub: string; name: string; phone: string | null; email: string | null; roles: string[]; locale: string; leadAlerts: boolean; channels: string[]; lastSeenAt: Date }
interface DeliveryRow { id: string; dedupeKey: string; leadId: string; staffSub: string; channel: string; status: string; scheduledFor: Date; reason?: string | null; sentAt?: Date | null }
interface TokenRow { id: string; sub: string; token: string; revokedAt: Date | null }
interface PortCall { input: Record<string, unknown>; opts: { idempotencyKey: string; queue?: boolean; tier?: string } }
type SendDirect = jest.Mock<(input: Record<string, unknown>, opts: PortCall['opts']) => Promise<unknown>>;
type Hub = { send: jest.Mock<(m: Record<string, unknown>) => Promise<unknown>>; channelMode: jest.Mock<(ch: string) => string> };

const staffOf = (o: Partial<Staff> = {}): Staff => ({ sub: SUB, name: 'Sam', phone: '+201000000099', email: 'ops-alert@example.com', roles: ['super_admin'], locale: 'en', leadAlerts: true, channels: [...CHANNELS], lastSeenAt: new Date(Date.now() - 1000), ...o });
const sent = (channel: Channel, id = 'ml_1') => ({ outcome: 'SENT', channel, messageLogId: id, retryable: false, invalidToken: false });

const build = (o: {
  env?: NodeJS.ProcessEnv; staff?: Partial<Staff>; lead?: { id: string; kind: string; orgName: string } | null; channels?: Channel[];
  hubAnswer?: (m: Record<string, unknown>) => unknown; hubMode?: string | ((ch: string) => string);
  answer?: (c: PortCall, n: number) => unknown; tokens?: TokenRow[];
  realPort?: { answer?: (c: unknown[]) => unknown; down?: boolean };
  devicesDown?: boolean;
} = {}) => {
  const staff = staffOf(o.staff ?? {});
  const lead = o.lead === null ? null : (o.lead ?? { id: LEAD_ID, kind: 'LAB', orgName: ORG });
  const channels = o.channels ?? CHANNELS;
  let rows: DeliveryRow[] = channels.map((channel, i) => ({ id: `la_${i + 1}`, dedupeKey: `lead:${LEAD_ID}:${i}:${channel}`, leadId: LEAD_ID, staffSub: SUB, channel, status: 'SCHEDULED', scheduledFor: new Date(Date.now() - 1000), reason: null, sentAt: null }));
  const updates: { id: string; data: Record<string, unknown> }[] = [];
  const revokes: { token: string; revokedAt: Date }[] = [];
  let tokens: TokenRow[] = (o.tokens ?? []).map((t) => ({ ...t }));
  const prisma = {
    opsStaffContact: { findUnique: jest.fn(async ({ where }: { where: { sub: string } }) => (where.sub === staff.sub ? staff : null)) },
    partnerLead: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => (lead && where.id === lead.id ? lead : null)) },
    leadAlertConfig: { findUnique: jest.fn(async () => ({ id: 'global', enabled: true, channels: [...CHANNELS], updatedBy: null, updatedAt: null })) },
    leadAlertDelivery: {
      findMany: jest.fn(async () => rows.filter((r) => r.status === 'SCHEDULED' && r.scheduledFor.getTime() <= Date.now()).map((r) => ({ ...r }))),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => { const r = rows.find((x) => x.id === where.id); return r ? { ...r } : null; }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        updates.push({ id: where.id, data });
        const r = rows.find((x) => x.id === where.id)!;
        Object.assign(r, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)));
        return { ...r };
      }),
    },
    deviceToken: {
      findMany: jest.fn(async ({ where }: { where: { sub: string } }) => tokens.filter((t) => t.sub === where.sub && t.revokedAt === null)),
      updateMany: jest.fn(async ({ where, data }: { where: { token: string; revokedAt: null }; data: { revokedAt: Date } }) => {
        revokes.push({ token: where.token, revokedAt: data.revokedAt });
        let count = 0;
        for (const t of tokens) if (t.token === where.token && t.revokedAt === null) { t.revokedAt = data.revokedAt; count++; }
        return { count };
      }),
    },
    // A re-delivery round: put the rows back to SCHEDULED with a new scheduledFor, so the layer's dispatch idempotency key (`${d.id}:${scheduledFor}`) is a new notification.
    _resetScheduled: (advanceMs = 1) => { rows = rows.map((r) => ({ ...r, status: 'SCHEDULED', reason: null, sentAt: null, scheduledFor: new Date(r.scheduledFor.getTime() + advanceMs) })); },
    get _rows() { return rows; },
    get _tokens() { return tokens; },
  };
  const modeOf: (ch: string) => string = typeof o.hubMode === 'function' ? o.hubMode : () => (typeof o.hubMode === 'string' ? o.hubMode : 'mock');
  const hub: Hub = { send: jest.fn(async (m: Record<string, unknown>) => (o.hubAnswer ? o.hubAnswer(m) : { ok: true, providerRef: 'prov-1' })), channelMode: jest.fn((ch: string) => modeOf(ch)) };
  const calls: PortCall[] = [];
  let n = 0;
  const sendDirect: SendDirect = jest.fn(async (input: Record<string, unknown>, opts: PortCall['opts']) => {
    calls.push({ input, opts }); n++;
    if (o.answer) return o.answer({ input, opts }, n);
    const ch = (input.targets as { channel: Channel }[])[0]!.channel;
    return sent(ch, `ml_${n}`);
  });
  let ports: unknown;
  let transport: { call: jest.Mock } | undefined;
  let enqueue: jest.Mock | undefined;
  if (o.realPort) {
    enqueue = jest.fn(async () => undefined);
    let tc = 0;
    transport = { call: jest.fn(async (...a: unknown[]) => { tc++; if (o.realPort!.down) throw new PortUnavailableError('PORT_NETWORK'); if (o.realPort!.answer) return o.realPort!.answer(a); const input = a[2] as { targets: { channel: Channel }[] }; return sent(input.targets[0]!.channel, `ml_${tc}`); }) };
    ports = new PortClients({ get: () => async () => ({}) } as never, new MemoryPortStateStore() as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
    (ports as { env: NodeJS.ProcessEnv }).env = o.env ?? {};
  } else {
    ports = { get: jest.fn(() => ({ sendDirect })) };
  }
  const direct = new DirectSendService(hub as never, ports as never);
  direct.env = o.env ?? {};
  // W1 slice 3 (Q-702): active push tokens and dead-token revocation go through CommsDeviceRegistry; the fake owner port is backed by the same in-memory device table.
  const deviceRegistry = new CommsDeviceRegistry({
    activeDevices: async ({ sub }: { sub: string }) => { if (o.devicesDown) throw new Error('owner down'); return { items: (await prisma.deviceToken.findMany({ where: { sub } })).map((t: TokenRow) => ({ id: t.id, platform: 'IOS', token: t.token, appVersion: null, locale: null, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() })), asOf: 'x' }; },
    revokeDevice: async ({ token }: { token?: string }) => { const r = await prisma.deviceToken.updateMany({ where: { token: token as string, revokedAt: null }, data: { revokedAt: new Date() } }); return { revoked: r.count > 0, asOf: 'x' }; },
  } as never);
  type Ctor = new (p: unknown, h: unknown, d?: DirectSendService, g?: unknown) => LeadAlertsService;
  const svc = new (LeadAlertsService as unknown as Ctor)(prisma as never, hub as never, direct, deviceRegistry as never);
  return { svc, hub, direct, ports, prisma, calls, sendDirect, updates, revokes, transport, enqueue, deviceRegistry };
};
const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; return null; } catch (e) { return e; } };
const shimOf = (svc: LeadAlertsService): Record<string, unknown> => (svc as unknown as { directSendShim: Record<string, unknown> }).directSendShim;

let savedQuiet: { s?: string; e?: string };
beforeEach(() => { savedQuiet = { s: process.env.QUIET_HOURS_START, e: process.env.QUIET_HOURS_END }; process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0'; });
afterEach(() => {
  if (savedQuiet.s === undefined) delete process.env.QUIET_HOURS_START; else process.env.QUIET_HOURS_START = savedQuiet.s;
  if (savedQuiet.e === undefined) delete process.env.QUIET_HOURS_END; else process.env.QUIET_HOURS_END = savedQuiet.e;
  jest.restoreAllMocks();
});

describe('LOCAL golden: the swap hands the hub the same objects as the unchanged createPlatformNotifier(hub) construction (three channels)', () => {
  it('flag off: EMAIL, WHATSAPP and PUSH produce the identical hub call list, and all three deliveries are SENT', async () => {
    const h = build({ env: {} });
    const r = await h.svc.processDue();
    expect(r).toEqual({ processed: 3 });
    expect(h.hub.send).toHaveBeenCalledTimes(3);
    // The parity oracle: a notifier built the way the service built it before this PR (the real hub as the first argument), same preferences getter, same intents.
    const controlHub: Hub = { send: jest.fn(async () => ({ ok: true, providerRef: 'prov-1' })), channelMode: jest.fn(() => 'mock') };
    const control = createPlatformNotifier(controlHub as never, {
      get: async (sub: string, ctx: { channel: string; purpose: string }) => {
        const c = sub === SUB ? staffOf() : undefined;
        const q = cfg();
        return { consent: !!c?.leadAlerts, optedOut: !c || !c.channels.includes(ctx.channel), quiet: { startHour: q.quietStart, endHour: q.quietEnd, tzOffsetMinutes: marketOffsetMinutes() } };
      },
    } as never);
    for (const channel of CHANNELS) {
      await control.service.dispatch({
        type: 'OPS_LEAD_ALERT', severity: 'IMPORTANT',
        recipient: { id: SUB, phone: '+201000000099', email: 'ops-alert@example.com', ...(channel === 'PUSH' ? { deviceIds: [`device:${SUB}`] } : {}), locale: 'en' },
        params: { org: ORG, kindLabel: 'Lab' }, channels: [channel],
        idempotencyKey: `control:${channel}`, metadata: { sub: SUB, templateId: 'ops.lead_alert' },
      });
    }
    expect(controlHub.send).toHaveBeenCalledTimes(3);
    expect(h.hub.send.mock.calls.map((c) => c[0])).toEqual(controlHub.send.mock.calls.map((c) => c[0]));
    expect(h.prisma._rows.map((x) => [x.channel, x.status, x.reason ?? null])).toEqual(CHANNELS.map((ch) => [ch, 'SENT', null]));
    expect(h.updates.filter((u) => u.data.status === 'SENT')).toHaveLength(3);
  });

  it('pins the exact OutboundMessage object per channel: the same fields the hub path passes today (no added key, no lost field)', async () => {
    const h = build({ env: {} });
    await h.svc.processDue();
    const [email, whatsapp, push] = h.hub.send.mock.calls.map((c) => c[0]);
    expect(email).toStrictEqual({ messageId: undefined, channel: 'EMAIL', sub: SUB, to: 'ops-alert@example.com', templateId: 'ops.lead_alert', locale: 'en', body: BODY.en, requestedLocale: 'en', templateVersion: 1, subject: 'Kiorly' });
    expect(whatsapp).toStrictEqual({ messageId: undefined, channel: 'WHATSAPP', sub: SUB, to: '+201000000099', templateId: 'ops.lead_alert', locale: 'en', body: BODY.en, requestedLocale: 'en', templateVersion: 1, subject: undefined, variables: { org: ORG, kindLabel: 'Lab' } });
    expect(push).toStrictEqual({ messageId: undefined, channel: 'PUSH', sub: SUB, to: `device:${SUB}`, templateId: 'ops.lead_alert', locale: 'en', body: BODY.en, requestedLocale: 'en', templateVersion: 1, subject: 'Kiorly' });
  });
});

describe('LOCAL explicit states stay on the hub (flag false, purpose forced local)', () => {
  it.each([
    ['flag false', { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'false' }],
    ['purpose forced local', { ...REMOTE, SEPARATION_NOTIFY_SENDDIRECT_LOCAL_PURPOSES: 'OPS_LEAD_ALERT' }],
  ])('%s: the hub receives all three messages, the port gets none', async (_n, env) => {
    const h = build({ env: env as NodeJS.ProcessEnv });
    const r = await h.svc.processDue();
    expect(r).toEqual({ processed: 3 });
    expect(h.hub.send).toHaveBeenCalledTimes(3);
    expect(h.calls).toHaveLength(0);
    expect(h.sendDirect).not.toHaveBeenCalled();
    expect(h.prisma._rows.map((x) => x.status)).toEqual(['SENT', 'SENT', 'SENT']);
  });
});

describe('REMOTE: the owner contract accepts the built input for all three channels; the hub is never called', () => {
  it('EMAIL, WHATSAPP and PUSH: one explicit target each, OPS_LEAD_ALERT, queue:false and no tier, fixed TRANSACTIONAL class omitted, default market', async () => {
    const h = build({ env: REMOTE });
    const r = await h.svc.processDue();
    expect(r).toEqual({ processed: 3 });
    expect(h.hub.send).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(3);
    expect(h.prisma._rows.map((x) => x.status)).toEqual(['SENT', 'SENT', 'SENT']);
    for (const { input, opts } of h.calls) {
      expect(() => assertSendDirectInput(input)).not.toThrow();
      expect(input).toMatchObject({ purpose: 'OPS_LEAD_ALERT', templateId: 'ops.lead_alert', locale: 'en', market: 'EG', body: BODY.en, sub: SUB });
      expect(input).not.toHaveProperty('recipient');
      expect(input).not.toHaveProperty('messageClass'); // fixed TRANSACTIONAL: passing it would be a 400
      expect(typeof input.issuedAt).toBe('string');
      expect(Math.abs(Date.now() - Date.parse(String(input.issuedAt)))).toBeLessThan(60_000);
      // queue:false on EVERY call and no tier: OPS_LEAD_ALERT is never queued (the alert state machine owns its retry)
      expect(opts).toEqual({ idempotencyKey: expect.stringMatching(/^ops-alert:[0-9a-f]{12}:[A-Z]+:[0-9]+$/), queue: false });
      expect(Object.keys(opts).sort()).toEqual(['idempotencyKey', 'queue']);
      expect(opts).not.toHaveProperty('tier');
      expect(opts.idempotencyKey).toMatch(KEY_RE);
      expect(opts.idempotencyKey.length).toBeLessThanOrEqual(DIRECT_KEY_MAX);
    }
    expect(h.calls[0]!.input).toMatchObject({ subject: 'Kiorly', targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: 'ops-alert@example.com' }] });
    expect(h.calls[0]!.input).not.toHaveProperty('variables');
    expect(h.calls[1]!.input).toMatchObject({ targets: [{ channel: 'WHATSAPP', kind: 'PHONE_E164', value: '+201000000099' }], variables: { org: ORG, kindLabel: 'Lab' } });
    expect(h.calls[1]!.input).not.toHaveProperty('subject');
    expect(h.calls[2]!.input).toMatchObject({ subject: 'Kiorly', targets: [{ channel: 'PUSH', kind: 'DEVICE_TOKEN', value: `device:${SUB}` }] });
  });

  it('an Arabic recipient keeps the Arabic body and subject on the wire; the key still carries the channel', async () => {
    const h = build({ env: REMOTE, staff: { locale: 'ar' }, channels: ['EMAIL', 'WHATSAPP'] });
    await h.svc.processDue();
    expect(h.hub.send).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[0]!.input).toMatchObject({ locale: 'ar', body: BODY.ar, subject: 'كيورلي', targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: 'ops-alert@example.com' }] });
    expect(h.calls[1]!.input).toMatchObject({ locale: 'ar', body: BODY.ar, variables: { org: ORG, kindLabel: 'معمل' }, targets: [{ channel: 'WHATSAPP', kind: 'PHONE_E164', value: '+201000000099' }] });
    for (const { input } of h.calls) expect(() => assertSendDirectInput(input)).not.toThrow();
  });

  it('devices() still reads the injected hub channelMode: in real mode without a bound token PUSH is NO_DEVICE and never crosses', async () => {
    const h = build({ env: REMOTE, channels: ['PUSH'], hubMode: 'real' });
    const r = await h.svc.processDue();
    expect(r).toEqual({ processed: 1 });
    expect(h.hub.channelMode).toHaveBeenCalledWith('PUSH');
    expect(h.calls).toHaveLength(0);
    expect(h.prisma._rows[0]).toMatchObject({ status: 'SKIPPED', reason: 'NO_DEVICE' });
  });
});

describe('five-outcome parity: LOCAL (hub) and REMOTE (owner) map to the same LeadAlertDelivery state', () => {
  const statusOf = (h: ReturnType<typeof build>, ch: Channel = 'EMAIL') => {
    const r = h.prisma._rows.find((x) => x.channel === ch)!;
    return { status: r.status, reason: r.reason ?? null, sent: !!r.sentAt };
  };
  it('SENT: hub ok and owner SENT both finish SENT with sentAt', async () => {
    const local = build({ env: {}, channels: ['EMAIL'], hubAnswer: () => ({ ok: true, providerRef: 'prov-1' }) });
    const remote = build({ env: REMOTE, channels: ['EMAIL'], answer: () => sent('EMAIL', 'ml_1') });
    await local.svc.processDue(); await remote.svc.processDue();
    expect(statusOf(local)).toEqual({ status: 'SENT', reason: null, sent: true });
    expect(statusOf(remote)).toEqual(statusOf(local));
    expect(remote.hub.send).not.toHaveBeenCalled();
  });
  it('DEFERRED: quiet hours hold the row SCHEDULED with QUIET_HOURS_DEFERRED in both modes; neither sender is called', async () => {
    const localHour = new Date(Date.now() + marketOffsetMinutes() * 60_000).getUTCHours();
    process.env.QUIET_HOURS_START = String(localHour); process.env.QUIET_HOURS_END = String((localHour + 3) % 24);
    const local = build({ env: {}, channels: ['EMAIL', 'WHATSAPP'] });
    const remote = build({ env: REMOTE, channels: ['EMAIL', 'WHATSAPP'] });
    await local.svc.processDue(); await remote.svc.processDue();
    for (const h of [local, remote]) {
      for (const ch of ['EMAIL', 'WHATSAPP'] as Channel[]) {
        const r = h.prisma._rows.find((x) => x.channel === ch)!;
        expect(r.status).toBe('SCHEDULED');
        expect(r.reason).toBe('QUIET_HOURS_DEFERRED');
        expect(r.scheduledFor.getTime()).toBeGreaterThan(Date.now() - 1000);
      }
    }
    expect(local.hub.send).not.toHaveBeenCalled();
    expect(remote.sendDirect).not.toHaveBeenCalled();
  });
  it('SKIPPED_CONSENT: no lead-alert consent gives SKIPPED/CONSENT in both modes, nothing sent', async () => {
    const local = build({ env: {}, channels: ['EMAIL'], staff: { leadAlerts: false } });
    const remote = build({ env: REMOTE, channels: ['EMAIL'], staff: { leadAlerts: false } });
    await local.svc.processDue(); await remote.svc.processDue();
    expect(statusOf(local)).toEqual({ status: 'SKIPPED', reason: 'CONSENT', sent: false });
    expect(statusOf(remote)).toEqual(statusOf(local));
    expect(local.hub.send).not.toHaveBeenCalled(); expect(remote.sendDirect).not.toHaveBeenCalled();
  });
  it('SKIPPED_OPTOUT: a channel the person turned off gives SKIPPED/OPT_OUT in both modes, nothing sent', async () => {
    const local = build({ env: {}, channels: ['WHATSAPP'], staff: { channels: ['EMAIL'] } });
    const remote = build({ env: REMOTE, channels: ['WHATSAPP'], staff: { channels: ['EMAIL'] } });
    await local.svc.processDue(); await remote.svc.processDue();
    expect(statusOf(local, 'WHATSAPP')).toEqual({ status: 'SKIPPED', reason: 'OPT_OUT', sent: false });
    expect(statusOf(remote, 'WHATSAPP')).toEqual(statusOf(local, 'WHATSAPP'));
    expect(local.hub.send).not.toHaveBeenCalled(); expect(remote.sendDirect).not.toHaveBeenCalled();
  });
  it('FAILED: a provider failure and an owner FAILED both finish FAILED (no sentAt); the error text is the one the sender reported', async () => {
    const local = build({ env: {}, channels: ['EMAIL'], hubAnswer: () => ({ ok: false, error: 'provider down' }) });
    const remote = build({ env: REMOTE, channels: ['EMAIL'], answer: () => ({ outcome: 'FAILED', channel: 'EMAIL', messageLogId: 'ml_1', retryable: false, invalidToken: false }) });
    await local.svc.processDue(); await remote.svc.processDue();
    expect(statusOf(local)).toEqual({ status: 'FAILED', reason: 'provider down', sent: false });
    expect(statusOf(remote)).toEqual({ status: 'FAILED', reason: 'SEND_FAILED', sent: false });
    expect(remote.hub.send).not.toHaveBeenCalled();
  });
  it('NO_* stays SKIPPED: a missing e-mail address is NO_RECIPIENT in both modes, the adapter never runs', async () => {
    const local = build({ env: {}, channels: ['EMAIL'], staff: { email: null } });
    const remote = build({ env: REMOTE, channels: ['EMAIL'], staff: { email: null } });
    await local.svc.processDue(); await remote.svc.processDue();
    expect(statusOf(local)).toEqual({ status: 'SKIPPED', reason: 'NO_RECIPIENT', sent: false });
    expect(statusOf(remote)).toEqual(statusOf(local));
    expect(local.hub.send).not.toHaveBeenCalled(); expect(remote.sendDirect).not.toHaveBeenCalled();
  });
});

describe('REMOTE owner answers: queued is never produced, SUPPRESSED/REFUSED map to FAILED without a throw', () => {
  it('a queued answer from a fake owner is treated as not ok (the helper never asks for a queue:false call to be queued)', async () => {
    const h = build({ env: REMOTE, channels: ['EMAIL'], answer: () => ({ queued: true, reason: 'PORT_NETWORK' }) });
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 1 });
    expect(h.prisma._rows[0]).toMatchObject({ status: 'FAILED', reason: 'QUEUED' });
  });
  it('SUPPRESSED maps to ADDRESS_SUPPRESSED and FAILED stays FAILED: both are FAILED deliveries today', async () => {
    const sup = build({ env: REMOTE, channels: ['EMAIL'], answer: () => ({ outcome: 'SUPPRESSED', channel: 'EMAIL', messageLogId: null, retryable: false, invalidToken: false }) });
    await sup.svc.processDue();
    expect(sup.prisma._rows[0]).toMatchObject({ status: 'FAILED', reason: 'ADDRESS_SUPPRESSED' });
  });
  it('a typed refusal (403) becomes the code only, never thrown out of processDue', async () => {
    const { PortError } = await import('@kiorly/platform/service-ports/service-ports-public');
    const h = build({ env: REMOTE, channels: ['EMAIL'], answer: () => { throw new PortError(403, 'DIRECT_SEND_CALLER_NOT_ALLOWED'); } });
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 1 });
    expect(h.prisma._rows[0]).toMatchObject({ status: 'FAILED', reason: 'DIRECT_SEND_CALLER_NOT_ALLOWED' });
  });
});

describe('owner down: FAILED with OWNER_UNAVAILABLE, no throw, no second send, no outbox row', () => {
  it('fake port throws PortUnavailableError (typed 503): one sendDirect call, delivery FAILED OWNER_UNAVAILABLE, processDue resolves', async () => {
    const h = build({ env: REMOTE, channels: ['EMAIL'], answer: () => { throw new PortUnavailableError('PORT_CIRCUIT_OPEN'); } });
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 1 });
    expect(h.sendDirect).toHaveBeenCalledTimes(1);
    expect(h.calls[0]!.opts.queue).toBe(false);
    expect(h.prisma._rows[0]).toMatchObject({ status: 'FAILED', reason: 'OWNER_UNAVAILABLE' });
    expect(h.prisma._rows[0]!.sentAt ?? null).toBeNull();
    // a second processDue pass does not send again: the row is FAILED, not SCHEDULED
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 0 });
    expect(h.sendDirect).toHaveBeenCalledTimes(1);
    expect(h.hub.send).not.toHaveBeenCalled();
  });
  it('real PortClients with queue:false: the transport is called once with the key, the outbox enqueue is never called (no row)', async () => {
    const h = build({ env: REMOTE, channels: ['EMAIL'], realPort: { down: true } });
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 1 });
    expect(h.transport!.call).toHaveBeenCalledTimes(1);
    const [def, op, input, key] = h.transport!.call.mock.calls[0] as [{ name: string }, string, Record<string, unknown>, string];
    expect(def.name).toBe('notify'); expect(op).toBe('sendDirect');
    expect(() => assertSendDirectInput(input)).not.toThrow();
    expect(key).toMatch(/^ops-alert:[0-9a-f]{12}:EMAIL:[0-9]+$/);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.prisma._rows[0]).toMatchObject({ status: 'FAILED', reason: 'OWNER_UNAVAILABLE' });
    expect(h.hub.send).not.toHaveBeenCalled();
  });
  it('real PortClients, owner up: one sendDirect through the transport, no outbox row, delivery SENT', async () => {
    const h = build({ env: REMOTE, channels: ['WHATSAPP'], realPort: {} });
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 1 });
    expect(h.transport!.call).toHaveBeenCalledTimes(1);
    const [def, op, input, key] = h.transport!.call.mock.calls[0] as [{ name: string }, string, Record<string, unknown>, string];
    expect(def.name).toBe('notify'); expect(op).toBe('sendDirect');
    expect(() => assertSendDirectInput(input)).not.toThrow();
    expect(key).toMatch(/^ops-alert:[0-9a-f]{12}:WHATSAPP:[0-9]+$/);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.prisma._rows[0]).toMatchObject({ status: 'SENT', reason: null });
    expect(h.updates.some((u) => u.id === 'la_1' && u.data.sentAt instanceof Date)).toBe(true);
  });
});

describe('B1 (IR): an owner failure on the PUSH device read is contained to that row', () => {
  it('marks only the PUSH row FAILED and still delivers the remaining rows in the same processDue batch', async () => {
    const h = build({ channels: ['PUSH', 'EMAIL'], devicesDown: true });
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 2 });
    const byChannel = Object.fromEntries(h.prisma._rows.map((r) => [r.channel, r]));
    expect(byChannel.PUSH).toMatchObject({ status: 'FAILED' });
    expect(byChannel.PUSH!.reason).toBeTruthy();
    expect(byChannel.EMAIL).toMatchObject({ status: 'SENT' });
    // the PUSH row is terminal FAILED: a second pass neither retries it nor blocks anything
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 0 });
  });
});

describe('REMOTE invalidToken: the shim revokes exactly the one DeviceToken row the owner reported dead', () => {
  const tokens = (): TokenRow[] => [
    { id: 'dt_1', sub: SUB, token: 'tok-live', revokedAt: null },
    { id: 'dt_2', sub: SUB, token: 'tok-dead', revokedAt: null },
  ];
  it('the dead token is revoked by token with revokedAt and no already-revoked row is touched; the live token stays live', async () => {
    const h = build({ env: REMOTE, channels: ['PUSH'], tokens: tokens(), answer: ({ input }) => {
      const to = (input.targets as { value: string }[])[0]!.value;
      return to === 'tok-dead'
        ? { outcome: 'FAILED', channel: 'PUSH', messageLogId: 'ml_2', retryable: false, invalidToken: true }
        : { outcome: 'SENT', channel: 'PUSH', messageLogId: 'ml_1', retryable: false, invalidToken: false };
    } });
    await expect(h.svc.processDue()).resolves.toEqual({ processed: 1 });
    expect(h.revokes).toHaveLength(1);
    expect(h.revokes[0]!.token).toBe('tok-dead');
    expect(h.revokes[0]!.revokedAt).toBeInstanceOf(Date);
    expect(h.prisma.deviceToken.updateMany).toHaveBeenCalledWith({ where: { token: 'tok-dead', revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(h.prisma._tokens.find((t) => t.id === 'dt_1')!.revokedAt).toBeNull();
    expect(h.prisma._tokens.find((t) => t.id === 'dt_2')!.revokedAt).toBeInstanceOf(Date);
    expect(h.calls).toHaveLength(2); // the two bound tokens are two sends (two keys), both queue:false
    for (const c of h.calls) expect(c.opts.queue).toBe(false);
    expect(h.calls[0]!.opts.idempotencyKey).not.toBe(h.calls[1]!.opts.idempotencyKey);
    expect(h.hub.send).not.toHaveBeenCalled();
  });
  it('when every bound token is already revoked, the mock-mode fallback device token is the one the owner reports dead and the shim revokes', async () => {
    const h = build({ env: REMOTE, channels: ['PUSH'], tokens: [{ id: 'dt_2', sub: SUB, token: 'tok-dead', revokedAt: new Date('2026-12-01T00:00:00Z') }], answer: () => ({ outcome: 'FAILED', channel: 'PUSH', messageLogId: null, retryable: false, invalidToken: true }) });
    // PUSH in mock mode with only a revoked token still falls back to device:<sub>; the fake owner reports it dead: one updateMany with that token
    await h.svc.processDue();
    expect(h.revokes).toEqual([{ token: `device:${SUB}`, revokedAt: expect.any(Date) }]);
  });
  it('no revocation on SENT or on FAILED without invalidToken', async () => {
    const ok = build({ env: REMOTE, channels: ['PUSH'], tokens: tokens(), answer: () => sent('PUSH', 'ml_1') });
    await ok.svc.processDue();
    expect(ok.revokes).toHaveLength(0);
    const bad = build({ env: REMOTE, channels: ['PUSH'], tokens: tokens(), answer: () => ({ outcome: 'FAILED', channel: 'PUSH', messageLogId: null, retryable: false, invalidToken: false }) });
    await bad.svc.processDue();
    expect(bad.revokes).toHaveLength(0);
    expect(bad.prisma._rows[0]).toMatchObject({ status: 'FAILED', reason: 'SEND_FAILED' });
  });
});

describe('the shim surface and the channel mode', () => {
  it('exposes exactly send and channelMode (a later layer change that needs a third member fails loudly) and delegates the mode to the injected hub', () => {
    const h = build({ env: REMOTE, hubMode: (ch) => (ch === 'PUSH' ? 'mock' : 'real') });
    const shim = shimOf(h.svc);
    expect(shim).toBeDefined();
    expect(Object.keys(shim).sort()).toEqual(['channelMode', 'send']);
    expect(typeof shim.send).toBe('function'); expect(typeof shim.channelMode).toBe('function');
    const shimMode = shim.channelMode as (ch: string) => string;
    expect(shimMode('PUSH')).toBe('mock'); expect(shimMode('EMAIL')).toBe('real'); expect(shimMode('WHATSAPP')).toBe('real');
    expect(h.hub.channelMode).toHaveBeenCalledWith('PUSH');
    expect(h.hub.channelMode).toHaveBeenCalledWith('EMAIL');
  });
  it('send returns only { ok, providerRef, error }: providerRef is the provider ref else the message log id, error is the typed code', async () => {
    const h = build({ env: REMOTE, channels: ['EMAIL'], answer: () => sent('EMAIL', 'ml_7') });
    const shim = shimOf(h.svc) as { send: (m: Record<string, unknown>) => Promise<Record<string, unknown>> };
    const msg = { channel: 'EMAIL', sub: SUB, to: 'ops-alert@example.com', templateId: 'ops.lead_alert', locale: 'en', body: BODY.en, subject: 'Kiorly' };
    const okOut = await shim.send(msg);
    expect(Object.keys(okOut).sort()).toEqual(['error', 'ok', 'providerRef']);
    expect(okOut).toEqual({ ok: true, providerRef: 'ml_7', error: undefined });
    const fail = build({ env: REMOTE, channels: ['EMAIL'], answer: () => ({ outcome: 'FAILED', channel: 'EMAIL', messageLogId: null, retryable: false, invalidToken: false }) });
    const failOut = await (shimOf(fail.svc) as { send: (m: Record<string, unknown>) => Promise<Record<string, unknown>> }).send(msg);
    expect(Object.keys(failOut).sort()).toEqual(['error', 'ok', 'providerRef']);
    expect(failOut).toEqual({ ok: false, providerRef: undefined, error: 'SEND_FAILED' });
  });
});

describe('idempotency keys: valid shape, unique per send call, new key on a layer retry (never a 409 under the same body)', () => {
  it('three channels give three distinct valid keys within the owner cap, no raw address in any key', async () => {
    const h = build({ env: REMOTE });
    await h.svc.processDue();
    const keys = h.calls.map((c) => c.opts.idempotencyKey);
    expect(new Set(keys).size).toBe(3);
    for (const k of keys) { expect(k).toMatch(/^ops-alert:[0-9a-f]{12}:(EMAIL|WHATSAPP|PUSH):[0-9]+$/); expect(k).toMatch(KEY_RE); expect(k.length).toBeLessThanOrEqual(DIRECT_KEY_MAX); expect(k).not.toContain('@'); expect(k).not.toContain('example.com'); expect(k).not.toContain('+20'); }
  });
  it('a re-delivery with a new schedule (a new layer notification) is a new logical call: every key differs from round one', async () => {
    const h = build({ env: REMOTE, channels: ['EMAIL'] });
    await h.svc.processDue();
    const first = h.calls[0]!.opts.idempotencyKey;
    h.prisma._resetScheduled(1000);
    await h.svc.processDue();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.opts.idempotencyKey).not.toBe(first);
    expect(h.calls[1]!.opts.queue).toBe(false);
    expect(h.calls.every((c) => c.opts.idempotencyKey.length <= DIRECT_KEY_MAX)).toBe(true);
  });
  it('a layer-level retry is a new logical call: two identical shim.send calls (same object, same notification state) get two distinct keys, never a 409', async () => {
    const h = build({ env: REMOTE, channels: ['EMAIL'] });
    const shim = shimOf(h.svc) as { send: (m: Record<string, unknown>) => Promise<Record<string, unknown>> };
    const msg = { messageId: undefined, channel: 'EMAIL', sub: SUB, to: 'ops-alert@example.com', templateId: 'ops.lead_alert', locale: 'en', body: BODY.en, requestedLocale: 'en', templateVersion: 1, subject: 'Kiorly' };
    await shim.send(msg); await shim.send(msg);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[0]!.opts).toEqual({ idempotencyKey: expect.stringMatching(/^ops-alert:[0-9a-f]{12}:EMAIL:1$/), queue: false });
    expect(h.calls[1]!.opts).toEqual({ idempotencyKey: expect.stringMatching(/^ops-alert:[0-9a-f]{12}:EMAIL:2$/), queue: false });
    expect(h.calls[0]!.opts.idempotencyKey).not.toBe(h.calls[1]!.opts.idempotencyKey);
  });
  it('two separate shim instances never share a key (per-instance nonce: a restarted process does not replay a previous process key)', async () => {
    const a = build({ env: REMOTE, channels: ['EMAIL'] });
    const b = build({ env: REMOTE, channels: ['EMAIL'] });
    await a.svc.processDue(); await b.svc.processDue();
    expect(a.calls[0]!.opts.idempotencyKey).not.toBe(b.calls[0]!.opts.idempotencyKey);
  });
});

describe('scanner shape: the notifier is built with the port-backed shim and no hub.send remains in the site', () => {
  const src = readFileSync(resolve(__dirname, 'lead-alerts.service.ts'), 'utf8');
  it('createPlatformNotifier first argument is the identifier directSendShim (contains shim)', () => {
    const m = src.match(/createPlatformNotifier\s*\(\s*([^,]+),/);
    expect(m?.[1]).toBe('this.directSendShim');
    expect(m![1]).toMatch(/shim/i);
    expect(src).not.toMatch(/createPlatformNotifier\s*\(\s*hub\b/);
  });
  it('neither the service nor the shim file calls hub.send directly (the only hub.send is the LOCAL branch of DirectSendService)', () => {
    for (const f of ['lead-alerts.service.ts', 'lead-alert-send-shim.ts']) {
      const s = readFileSync(resolve(__dirname, f), 'utf8');
      expect(s).not.toMatch(/\bhub\s*\.\s*send\s*\(/);
    }
  });
});

describe('DI: PartnerLeadsModule provides DirectSendService and resolves PortClients from the container', () => {
  const FLAG = 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE';
  const prev = process.env[FLAG];
  beforeEach(() => { process.env[FLAG] = 'true'; });
  afterEach(() => { if (prev === undefined) delete process.env[FLAG]; else process.env[FLAG] = prev; });

  it('PartnerLeadsModule lists DirectSendService as a provider and does not import ServicePortsModule (the monolith has no port server)', () => {
    const src = readFileSync(resolve(__dirname, 'partner-leads.module.ts'), 'utf8');
    expect(src).toMatch(/providers: \[[^\]]*DirectSendService[^\]]*LeadAlertsService/);
    expect(src).not.toMatch(/ServicePortsModule/);
    expect(src).not.toMatch(/imports:/);
  });

  it('boots, resolves PortClients lazily, and all three sites cross to notify.sendDirect (hub.send never called)', async () => {
    const h = build({ env: {} });
    const calls: PortCall[] = [];
    const sendDirect = jest.fn(async (i: Record<string, unknown>, o: PortCall['opts']) => { calls.push({ input: i, opts: o }); const ch = (i.targets as { channel: Channel }[])[0]!.channel; return sent(ch, 'ml_1'); });
    const fakePorts = { get: () => ({ sendDirect }) };
    @Module({ providers: [{ provide: PortClients, useValue: fakePorts }], exports: [PortClients] })
    class PortsHost {}
    @Module({ providers: [DirectSendService, LeadAlertsService, { provide: CommsDeviceRegistry, useValue: h.deviceRegistry }, { provide: MessagingHub, useValue: h.hub }, { provide: PrismaService, useValue: h.prisma }] })
    class LeadsLike {}
    const mod = await Test.createTestingModule({ imports: [PortsHost, LeadsLike] }).compile();
    await mod.init();
    try {
      expect(mod.get(DirectSendService).isRemote('OPS_LEAD_ALERT')).toBe(true);
      const alerts = mod.get(LeadAlertsService);
      await expect(alerts.processDue()).resolves.toEqual({ processed: 3 });
      expect(calls).toHaveLength(3);
      for (const c of calls) { expect(c.opts.queue).toBe(false); expect(c.opts).not.toHaveProperty('tier'); expect(() => assertSendDirectInput(c.input)).not.toThrow(); }
      expect(calls.map((c) => c.opts.idempotencyKey.split(':')[3])).toEqual(['1', '2', '3']);
      expect(h.hub.send).not.toHaveBeenCalled();
      expect(h.prisma._rows.map((r) => r.status)).toEqual(['SENT', 'SENT', 'SENT']);
    } finally { await mod.close(); }
  });

  it('without any PortClients in the container (the monolith) a REMOTE flag is a typed refusal per delivery, never a hub.send call', async () => {
    const h = build({ env: {} });
    @Module({ providers: [DirectSendService, LeadAlertsService, { provide: CommsDeviceRegistry, useValue: h.deviceRegistry }, { provide: MessagingHub, useValue: h.hub }, { provide: PrismaService, useValue: h.prisma }] })
    class Bare {}
    const mod = await Test.createTestingModule({ imports: [Bare] }).compile();
    await mod.init();
    try {
      expect(mod.get(DirectSendService).isRemote('OPS_LEAD_ALERT')).toBe(true);
      await expect(mod.get(LeadAlertsService).processDue()).resolves.toEqual({ processed: 3 });
      expect(h.hub.send).not.toHaveBeenCalled();
      expect(h.prisma._rows.map((r) => [r.status, r.reason])).toEqual(CHANNELS.map(() => ['FAILED', 'DIRECT_SEND_NOT_CONFIGURED']));
    } finally { await mod.close(); }
  });
});
