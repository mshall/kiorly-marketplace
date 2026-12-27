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
type Hub = { send: jest.Mock<(m: Record<string, unknown>) => Promise<unknown>>; channelMode: (ch: string) => string };

const staffOf = (o: Partial<Staff> = {}): Staff => ({ sub: SUB, name: 'Sam', phone: '+201000000099', email: 'ops-alert@example.com', roles: ['super_admin'], locale: 'en', leadAlerts: true, channels: [...CHANNELS], lastSeenAt: new Date(Date.now() - 1000), ...o });
const sent = (channel: Channel, id = 'ml_1') => ({ outcome: 'SENT', channel, messageLogId: id, retryable: false, invalidToken: false });

const build = (o: {
  env?: NodeJS.ProcessEnv; staff?: Partial<Staff>; lead?: { id: string; kind: string; orgName: string } | null;
  hubAnswer?: (m: Record<string, unknown>) => unknown; hubMode?: string | ((ch: string) => string);
  answer?: (c: PortCall, n: number) => unknown; tokens?: TokenRow[];
  realPort?: { answer?: (c: unknown[]) => unknown; down?: boolean };
} = {}) => {
  const staff = staffOf(o.staff ?? {});
  const lead = o.lead === null ? null : (o.lead ?? { id: LEAD_ID, kind: 'LAB', orgName: ORG });
  let rows: DeliveryRow[] = CHANNELS.map((channel, i) => ({ id: `la_${i + 1}`, dedupeKey: `lead:${LEAD_ID}:${i}:${channel}`, leadId: LEAD_ID, staffSub: SUB, channel, status: 'SCHEDULED', scheduledFor: new Date(Date.now() - 1000), reason: null, sentAt: null }));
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
    // A retry round: put the rows of this staff member back to SCHEDULED, as if the same business event is processed again.
    _resetScheduled: () => { rows = rows.map((r) => ({ ...r, status: 'SCHEDULED', reason: null, sentAt: null })); },
    get _rows() { return rows; },
    get _tokens() { return tokens; },
  };
  const mode = typeof o.hubMode === 'function' ? o.hubMode : () => o.hubMode ?? 'mock';
  const hub: Hub = { send: jest.fn(async (m: Record<string, unknown>) => (o.hubAnswer ? o.hubAnswer(m) : { ok: true, providerRef: 'prov-1' })), channelMode: (ch: string) => mode(ch) };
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
    transport = { call: jest.fn(async (...a: unknown[]) => { tc++; if (o.realPort!.down) throw new PortUnavailableError('PORT_NETWORK'); return o.realPort!.answer ? o.realPort!.answer(a) : sent('EMAIL', `ml_${tc}`); }) };
    ports = new PortClients({ get: () => async () => ({}) } as never, new MemoryPortStateStore() as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
    (ports as { env: NodeJS.ProcessEnv }).env = o.env ?? {};
  } else {
    ports = { get: jest.fn(() => ({ sendDirect })) };
  }
  const direct = new DirectSendService(hub as never, ports as never);
  direct.env = o.env ?? {};
  type Ctor = new (p: unknown, h: unknown, d?: DirectSendService) => LeadAlertsService;
  const svc = new (LeadAlertsService as unknown as Ctor)(prisma as never, hub as never, direct);
  return { svc, hub, direct, ports, prisma, calls, sendDirect, updates, revokes, transport, enqueue };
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
    const controlHub: Hub = { send: jest.fn(async () => ({ ok: true, providerRef: 'prov-1' })), channelMode: () => 'mock' };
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
