/**
 * P12-02-5a: composition and key-bound specs for the lead-notifier sites (DeepSeek blockers B1 and B2 on PR 646).
 * B1: the real provider list of `LeadsModule` (DirectSendService and LeadNotifier, read from the module metadata) is booted by Nest WITHOUT importing `ServicePortsModule` in the feature module
 *     (that module only exists in the service entry points); `PortClients` comes from the container, `ports` is defined, and all four sites cross to `notify.sendDirect` with the flag on.
 * B2: every site's key stays within the owner's 120 character cap for UUID subs and for max-length ids.
 * FIXTURE_TESTED, synthetic data only.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PortClients, assertSendDirectInput } from '@kiorly/platform/service-ports/service-ports-public';
import { DIRECT_KEY_MAX, DirectSendService, directKey } from '../common/ports/direct-send.service';
import { LeadNotifier } from './lead-notifier';
import { LeadsModule } from './leads.module';

const UUID = '123e4567-e89b-12d3-a456-426614174000';
const LONG = 'x'.repeat(40);
const cfg = { notifications: { applicantAck: true, teamAlert: true } } as never;
const notice = { id: LONG, ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', locale: 'en' as const, email: 'applicant@example.com' };
const staff = { sub: UUID, email: 'staff@example.com', locale: 'en' };

describe('B1: the real LeadsModule providers get PortClients from the container', () => {
  const FLAG = 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE';
  const prev = process.env[FLAG];
  beforeEach(() => { process.env[FLAG] = 'true'; });
  afterEach(() => { if (prev === undefined) delete process.env[FLAG]; else process.env[FLAG] = prev; });

  it('LeadsModule provides both classes and does not import ServicePortsModule (the monolith has no port server)', () => {
    const providers = Reflect.getMetadata('providers', LeadsModule) as unknown[];
    expect(providers).toEqual(expect.arrayContaining([DirectSendService, LeadNotifier]));
    expect(Reflect.getMetadata('imports', LeadsModule) ?? []).toHaveLength(0);
  });

  it('boots, resolves PortClients lazily, and all four sites cross to sendDirect (hub never called)', async () => {
    const calls: [Record<string, unknown>, { idempotencyKey: string }][] = [];
    const sendDirect = jest.fn(async (i: Record<string, unknown>, o: { idempotencyKey: string }) => { calls.push([i, o]); return { outcome: 'SENT', messageLogId: 'ml_1', retryable: false, invalidToken: false }; });
    const fakePorts = { get: () => ({ sendDirect }) };
    const hub = { send: jest.fn(async () => ({ ok: true })), channelMode: () => 'mock' };
    const prisma = { opsStaffContact: { findMany: async () => [staff], findFirst: async () => staff }, leadEvent: { create: async () => ({}) } };
    // PortClients lives in a DIFFERENT module than the lead providers, exactly as ServicePortsModule does in a service entry point.
    @Module({ providers: [{ provide: PortClients, useValue: fakePorts }], exports: [PortClients] })
    class PortsHost {}
    const lead = (Reflect.getMetadata('providers', LeadsModule) as unknown[]).filter((p) => p === DirectSendService || p === LeadNotifier);
    @Module({ providers: [...(lead as never[]), { provide: MessagingHub, useValue: hub }, { provide: PrismaService, useValue: prisma }] })
    class LeadsLike {}
    const mod = await Test.createTestingModule({ imports: [PortsHost, LeadsLike] }).compile();
    await mod.init();
    try {
      const direct = mod.get(DirectSendService);
      expect(direct.isRemote('LEAD_ACK_AND_TEAM_NOTICE')).toBe(true);
      const n = mod.get(LeadNotifier);
      await n.onNewLead(notice, cfg);
      await n.onOnboardingAssigned({ leadId: 'l1', requestId: 'r1', ref: 'KL-0001', assigneeSub: UUID, providerType: 'CLINIC', mode: 'SELF', assignedAt: new Date() });
      await n.onLeadReminder({ leadId: 'l1', ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', since: new Date(), target: 'owner', level: 'REMIND' }, [staff]);
      // ack, team, assignee, reminder
      expect(calls.map(([, o]) => o.idempotencyKey.split(':')[0]).sort()).toEqual(['lead-ack', 'lead-assigned', 'lead-remind', 'lead-team']);
      expect(hub.send).not.toHaveBeenCalled();
      for (const [i] of calls) expect(() => assertSendDirectInput(i)).not.toThrow();
    } finally { await mod.close(); }
  });

  it('without any PortClients in the container (the monolith) a REMOTE flag is a typed refusal, never a hub call', async () => {
    const hub = { send: jest.fn(async () => ({ ok: true })) };
    @Module({ providers: [DirectSendService, { provide: MessagingHub, useValue: hub }] })
    class Bare {}
    const mod = await Test.createTestingModule({ imports: [Bare] }).compile();
    await mod.init();
    try {
      const r = await mod.get(DirectSendService).send({ site: 'LEAD_ACK_AND_TEAM_NOTICE', key: 'lead-ack:lead1', msg: { channel: 'EMAIL', to: 'a@example.com', templateId: 't1', locale: 'en', body: 'b' } });
      expect(r).toEqual({ ok: false, error: 'DIRECT_SEND_NOT_CONFIGURED' });
      expect(hub.send).not.toHaveBeenCalled();
    } finally { await mod.close(); }
  });
});

describe('B2: idempotency keys stay within the owner cap', () => {
  const KEY = /^[A-Za-z0-9][A-Za-z0-9:_.-]{7,119}$/;
  const keys = async () => {
    const out: string[] = [];
    const sendDirect = jest.fn(async (_i: unknown, o: { idempotencyKey: string }) => { out.push(o.idempotencyKey); return { outcome: 'SENT' }; });
    const direct = new DirectSendService({ send: jest.fn() } as never, { get: () => ({ sendDirect }) } as never);
    direct.env = { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true' } as NodeJS.ProcessEnv;
    const prisma = { opsStaffContact: { findMany: async () => [staff], findFirst: async () => staff }, leadEvent: { create: async () => ({}) } };
    const n = new LeadNotifier({ send: jest.fn() } as never, prisma as never, direct);
    const far = new Date('2026-12-27T00:00:00Z');
    await n.onNewLead(notice, cfg);
    await n.onOnboardingAssigned({ leadId: LONG, requestId: LONG, ref: 'KL-0001', assigneeSub: UUID, providerType: 'CLINIC', mode: 'SELF', assignedAt: far });
    await n.onLeadReminder({ leadId: LONG, ref: 'KL-0001', providerType: 'CLINIC', mode: 'SELF', since: far, target: 'owner', level: 'ESCALATE' }, [staff]);
    return out;
  };
  it('UUID sub (36) and 40-character ids: every key is valid and at most 120 characters', async () => {
    const out = await keys();
    expect(out).toHaveLength(4);
    for (const k of out) { expect(k.length).toBeLessThanOrEqual(DIRECT_KEY_MAX); expect(k).toMatch(KEY); }
  });
  it('the lead-assigned key for a UUID sub and ordinary ids is 120 or fewer and keeps the readable parts', () => {
    const k = directKey('lead-assigned', 'ro_01HZZZZZZZZZZZZZZZZZZZZZZZ', '1798329600000', UUID);
    expect(k.length).toBeLessThanOrEqual(DIRECT_KEY_MAX);
    expect(k).toContain(UUID);
  });
  it('a key that would exceed the cap is shortened deterministically (same parts, same key; different parts, different key)', () => {
    const a = directKey('p', LONG, LONG, LONG, LONG);
    expect(a.length).toBeLessThanOrEqual(DIRECT_KEY_MAX);
    expect(a).toBe(directKey('p', LONG, LONG, LONG, LONG));
    expect(a).not.toBe(directKey('p', LONG, LONG, LONG, 'y'.repeat(40)));
    expect(a).toMatch(KEY);
  });
});
