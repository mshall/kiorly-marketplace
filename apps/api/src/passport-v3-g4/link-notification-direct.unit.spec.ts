/**
 * P12-02-5a slice 2, site 1: `passport-v3-g4/link-notification.service.ts` (PUSH_PASSPORT_LINK) through `DirectSendService` (merged in PR 646).
 * Plan: Clinic `_docs/separation/P12_02_5A_5D_MARKETPLACE_SWAP_PLAN_2026-12-27.md` sections 4.1 and 7.
 * The LOCAL parity oracle is `src/direct-send-local-golden.unit.spec.ts` (unchanged, still green); this file pins the helper wiring and the REMOTE behaviour.
 * FIXTURE_TESTED, synthetic data only (reserved tokens, no real device).
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  MemoryPortStateStore, PortClients, PortError, PortUnavailableError, assertSendDirectInput,
} from '@kiorly/platform/service-ports/service-ports-public';
import { DIRECT_KEY_MAX, DirectSendService, type DirectSendMessage } from '../common/ports/direct-send.service';
import { NotificationPreferenceReads } from '../common/ports/notification-preference-reads';
import { refHash } from './link-intent-core';
import { LinkNotificationService } from './link-notification.service';
import * as policyCore from './notification-policy-core';
import { buildLockScreenPayload, dedupeKey } from './notification-policy-core';
import { ROUTE_REGISTRY, entryFor, type IntentKind } from './route-registry-core';
import { CommsDeviceRegistry } from '../common/ports/comms-device-registry';

const REMOTE = { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true' } as NodeJS.ProcessEnv;
/** The comms owner's answer for a subject without a stored PUSH row (enabled, no own quiet hours): the facts these specs had with the old `notificationPreference: null` stub. */
const DEFAULT_PREFS = new NotificationPreferenceReads({ getPreferences: async () => ({ items: [{ channel: 'PUSH', enabled: true, quietStart: null, quietEnd: null, source: 'DEFAULT' }], asOf: '2026-12-27T12:00:00.000Z' }) } as never);
const REF = 'li_AAAAAAAAAAAAAAAAAAAAAA';
const SUB = 'sub-1';
const at = new Date('2026-12-27T12:00:00Z');
const UUID = '123e4567-e89b-12d3-a456-426614174000';
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:_.-]{7,119}$/;
const SENT = { outcome: 'SENT', channel: 'PUSH', messageLogId: 'ml_push_1', retryable: false, invalidToken: false };
type Call = [Record<string, unknown>, { idempotencyKey: string; tier?: string; queue?: boolean }];

const intent = (kind: string) => ({ id: 'int1', refHash: refHash(REF), state: 'ISSUED', kind, objectRef: 'obj1', subjectSub: SUB, expiresAt: new Date('2027-01-20T00:00:00Z') });
const codeOf = (e: unknown): string => ((e as { getResponse?: () => { code?: string } }).getResponse?.().code ?? (e as { code?: string }).code ?? '');
const statusOf = (e: unknown): number => (e as { getStatus?: () => number }).getStatus?.() ?? 0;

interface DeviceRow { id: string; token: string; sub: string; revokedAt: Date | null }
/** In-memory device rows: `updateMany` applies the exact `{ id, revokedAt: null }` filter, so a revoke can only touch the one live row named by id. */
const deviceTable = (devs: { id: string; token: string }[], preRevoked: { id: string; token: string }[] = []) => {
  const rows: DeviceRow[] = [...devs.map((d) => ({ ...d, sub: SUB, revokedAt: null as Date | null })), ...preRevoked.map((d) => ({ ...d, sub: SUB, revokedAt: new Date('2026-12-01T00:00:00Z') }))];
  const updateMany = jest.fn(async (a: { where: { id: string; sub?: string; revokedAt: null }; data: { revokedAt: Date } }) => {
    let count = 0;
    for (const r of rows) if (r.id === a.where.id && r.revokedAt === null && (a.where.sub === undefined || r.sub === a.where.sub)) { r.revokedAt = a.data.revokedAt; count++; }
    return { count };
  });
  return { rows, updateMany };
};

const deps = (kind: string, devs: { id: string; token: string }[], preRevoked: { id: string; token: string }[] = [], hubAnswer: () => unknown = () => ({ ok: true })) => {
  const devices = deviceTable(devs, preRevoked);
  // Realistic dedupe table: a claim (create/upsert/updateMany) is visible to the next plan's findUnique, so a retry after a failed read is actually tested.
  const dedupeRows = new Map<string, Record<string, unknown>>();
  const dedupe = {
    findUnique: jest.fn(async ({ where }: { where: { key: string } }) => ((dedupeRows.get(where.key) ?? null) as never)),
    create: jest.fn(async ({ data }: { data: Record<string, unknown> & { key: string } }) => { dedupeRows.set(data.key, { ...data }); return data; }),
    upsert: jest.fn(async ({ where, create, update }: { where: { key: string }; create: Record<string, unknown> & { key: string }; update: Record<string, unknown> }) => { const cur = dedupeRows.get(where.key); const row = cur ? { ...cur, ...update } : { ...create }; dedupeRows.set(where.key, row); return row; }),
    updateMany: jest.fn(async ({ where, data }: { where: { key: string; status?: { in: string[] } }; data: Record<string, unknown> }) => { let count = 0; for (const [k, v] of dedupeRows) if (k === where.key && (!where.status?.in || where.status.in.includes(String(v.status)))) { dedupeRows.set(k, { ...v, ...data }); count++; } return { count }; }),
  };
  const prisma = {
    passportV3LinkIntent: { findUnique: async () => intent(kind) },
    notificationPreference: { findUnique: async () => null },
    passportV3PushBinding: { findMany: async () => [...devs, ...preRevoked].map((d) => ({ deviceTokenId: d.id })) },
    passportV3NotifyDedupe: dedupe,
    deviceToken: {
      findMany: jest.fn(async () => devices.rows.filter((r) => r.revokedAt === null).map((r) => ({ id: r.id, token: r.token }))),
      updateMany: devices.updateMany,
    },
  };
  const hubCalls: Record<string, unknown>[] = [];
  const hub = { send: jest.fn(async (m: Record<string, unknown>) => { hubCalls.push(m); return hubAnswer(); }), channelMode: () => 'mock' };
  // W1 slice 3 (Q-702): the service reads/revokes through CommsDeviceRegistry; this fake owner port is backed by the same in-memory device table.
  const registry = new CommsDeviceRegistry({
    devicesByIds: async ({ sub, ids }: { sub: string; ids: string[] }) => ({ items: devices.rows.filter((r) => r.revokedAt === null && r.sub === sub && ids.includes(r.id)).map((r) => ({ id: r.id, platform: 'IOS', token: r.token, appVersion: null, locale: null, createdAt: '2027-03-10T10:00:00.000Z', lastSeenAt: '2027-03-10T11:00:00.000Z' })), asOf: 'x' }),
    revokeDevice: async (c: { id?: string; sub?: string; token?: string }) => { const r = await devices.updateMany({ where: { id: c.id as string, sub: c.sub, revokedAt: null }, data: { revokedAt: new Date() } }); return { revoked: r.count > 0, asOf: 'x' }; },
  } as never);
  return { prisma, hub, hubCalls, devices, dedupe, registry };
};

const harness = (o: {
  env?: NodeJS.ProcessEnv; kind?: string; devs?: { id: string; token: string }[]; preRevoked?: { id: string; token: string }[];
  hubAnswer?: () => unknown; answer?: (c: Call, n: number) => unknown;
  owner?: { devicesDown?: boolean; revokeDown?: boolean };
} = {}) => {
  const devs = o.devs ?? [{ id: 'd1', token: 'tok-1' }, { id: 'd2', token: 'tok-2' }];
  const d = deps(o.kind ?? 'PHARMACY_RECEIPT', devs, o.preRevoked ?? [], o.hubAnswer);
  const calls: Call[] = [];
  let n = 0;
  const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => { calls.push([input, opts]); n++; return o.answer ? o.answer([input, opts], n) : SENT; });
  const direct = new DirectSendService(d.hub as never, { get: () => ({ sendDirect }) } as never);
  direct.env = o.env ?? {};
  let devicesDown = o.owner?.devicesDown === true;
  let revokeDown = o.owner?.revokeDown === true;
  const ownerRegistry = o.owner ? new CommsDeviceRegistry({
    devicesByIds: async ({ sub, ids }: { sub: string; ids: string[] }) => {
      if (devicesDown) throw new Error('owner down');
      return { items: d.devices.rows.filter((r) => r.revokedAt === null && r.sub === sub && ids.includes(r.id)).map((r) => ({ id: r.id, platform: 'IOS', token: r.token, appVersion: null, locale: null, createdAt: '2027-01-01T00:00:00.000Z', lastSeenAt: '2027-01-01T00:00:00.000Z' })), asOf: 'x' };
    },
    revokeDevice: async (c: { id?: string; sub?: string; token?: string }) => {
      if (revokeDown) throw new Error('owner down');
      const r = await d.devices.updateMany({ where: { id: c.id as string, sub: c.sub, revokedAt: null }, data: { revokedAt: new Date() } });
      return { revoked: r.count > 0, asOf: 'x' };
    },
  } as never) : d.registry;
  const svc = new LinkNotificationService(d.prisma as never, d.hub as never, DEFAULT_PREFS, direct, ownerRegistry as never);
  return { svc, direct, sendDirect, calls, setDevicesDown: (v: boolean) => { devicesDown = v; }, setRevokeDown: (v: boolean) => { revokeDown = v; }, ...d };
};

const expectedMsg = (kind: IntentKind, token: string, locale: 'en' | 'ar' = 'en'): DirectSendMessage => {
  const p = buildLockScreenPayload(kind, locale, REF);
  return { channel: 'PUSH', sub: SUB, to: token, templateId: p.templateId, locale: locale === 'ar' ? 'ar' : 'en', body: p.body, subject: p.title, data: { ...p.data, collapseId: p.collapseId }, messageClass: entryFor(kind).notify === 'REMINDER' ? 'REMINDER' : 'TRANSACTIONAL' };
};

const prevDispatch = process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH;
beforeEach(() => { process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH = 'true'; });
afterEach(() => {
  jest.restoreAllMocks();
  if (prevDispatch === undefined) delete process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH; else process.env.KX_PASSPORT_V3_G4_PUSH_DISPATCH = prevDispatch;
});

describe('LOCAL through the helper is the hub, unchanged (flag off, false, or purpose forced local)', () => {
  it.each([[{}], [{ SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'false' }], [{ ...REMOTE, SEPARATION_NOTIFY_SENDDIRECT_LOCAL_PURPOSES: 'PUSH_PASSPORT_LINK' }]])('hub receives exactly the object built today, no port call (%j)', async (env) => {
    const { svc, hub, hubCalls, sendDirect, calls, devices } = harness({ env: env as NodeJS.ProcessEnv });
    const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(2);
    expect(sendDirect).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(hub.send).toHaveBeenCalledTimes(2);
    expect(hubCalls).toEqual([expectedMsg('PHARMACY_RECEIPT', 'tok-1'), expectedMsg('PHARMACY_RECEIPT', 'tok-2')]);
    for (const m of hubCalls) expect(Object.keys(m)).not.toContain('market'); // F-4: the helper adds the market only in REMOTE, never to the LOCAL object
    expect(devices.updateMany).not.toHaveBeenCalled();
  });
  it('a refusing hub answer still counts every device as a delivery (today\'s behaviour) and revokes nothing itself', async () => {
    const { svc, hub, devices } = harness({ env: {}, hubAnswer: () => ({ ok: false }) });
    const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(2);
    expect(hub.send).toHaveBeenCalledTimes(2);
    expect(devices.updateMany).not.toHaveBeenCalled();
  });
});

describe('REMOTE: every IntentKind is accepted by the owner contract, never the hub', () => {
  it.each(ROUTE_REGISTRY.map((r) => [r.intent]))('%s', async (kind) => {
    const { svc, hub, calls, sendDirect } = harness({ env: REMOTE, kind: kind as string });
    const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    const k = kind as IntentKind;
    expect(r.deliveries).toBe(2);
    expect(hub.send).not.toHaveBeenCalled();
    expect(sendDirect).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    for (const [i, [input]] of calls.entries()) {
      expect(() => assertSendDirectInput(input)).not.toThrow();
      const p = buildLockScreenPayload(k, 'en', REF);
      expect(input).toMatchObject({
        purpose: 'PUSH_PASSPORT_LINK', templateId: p.templateId, locale: 'en', market: 'EG', sub: SUB, subject: p.title, body: p.body,
        messageClass: entryFor(k).notify === 'REMINDER' ? 'REMINDER' : 'TRANSACTIONAL',
        data: { i: REF, v: 1, collapseId: p.collapseId },
        targets: [{ channel: 'PUSH', kind: 'DEVICE_TOKEN', value: i === 0 ? 'tok-1' : 'tok-2' }],
      });
      expect(Object.keys(input.data as object).sort()).toEqual(['collapseId', 'i', 'v']); // the contract's exact data shape
      expect(input).not.toHaveProperty('recipient');
    }
    for (const [, opts] of calls) expect(opts).toEqual({ idempotencyKey: expect.any(String), tier: 'hour' });
  });
  it('REMOTE for a REMINDER kind keeps REMINDER and an unreviewed locale (fr) is still mapped to en', async () => {
    const { svc, calls, hub } = harness({ env: REMOTE, kind: 'CLINIC_APPOINTMENT' });
    await svc.plan({ sub: SUB, ref: REF, locale: 'fr', at }, at);
    expect(hub.send).not.toHaveBeenCalled();
    for (const [input] of calls) { expect(() => assertSendDirectInput(input)).not.toThrow(); expect(input).toMatchObject({ locale: 'en', messageClass: 'REMINDER' }); }
  });
});

describe('REMOTE: idempotency key per device (business event, one key per device, capped)', () => {
  it('key is plink:<40 of the dedupe key>:<device id>; two devices give two keys, a repeat gives the same key', async () => {
    const h = harness({ env: REMOTE });
    await h.svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    const keys = h.calls.map(([, o]) => o.idempotencyKey);
    const dk = dedupeKey(SUB, 'PHARMACY_RECEIPT', 'obj1', at);
    expect(keys[0]).toBe(`plink:${dk.slice(0, 40)}:d1`);
    expect(keys[1]).toBe(`plink:${dk.slice(0, 40)}:d2`);
    expect(keys[0]).not.toBe(keys[1]);
    expect(new Set(keys).size).toBe(2);
    const again = harness({ env: REMOTE });
    await again.svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(again.calls.map(([, o]) => o.idempotencyKey)).toEqual(keys); // same business event -> same keys
    for (const k of keys) { expect(k).toMatch(KEY_RE); expect(k.length).toBeLessThanOrEqual(DIRECT_KEY_MAX); }
  });
  it('UUID and over-long / unsafe device ids stay within the 120 cap and remain distinct', async () => {
    const devs = [{ id: UUID, token: 'tok-u' }, { id: 'x'.repeat(40), token: 'tok-40' }, { id: 'y'.repeat(100), token: 'tok-100' }, { id: 'id with space', token: 'tok-s' }];
    const { svc, calls, hub } = harness({ env: REMOTE, devs });
    const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(4);
    expect(hub.send).not.toHaveBeenCalled();
    const keys = calls.map(([, o]) => o.idempotencyKey);
    expect(new Set(keys).size).toBe(4);
    for (const k of keys) { expect(k.length).toBeLessThanOrEqual(DIRECT_KEY_MAX); expect(k).toMatch(KEY_RE); expect(k.split(':')[0]).toBe('plink'); }
    expect(keys[0]).toContain(UUID); // a readable safe id is kept
    expect(keys[3]).not.toContain('space'); // an unsafe id is replaced by a hash part
    for (const [input] of calls) expect(() => assertSendDirectInput(input)).not.toThrow();
  });
});

describe('REMOTE: answer mapping, deliveries and logs', () => {
  const rows: [string, () => unknown, number][] = [
    ['SENT counts every accepted device', () => SENT, 2],
    ['ACCEPTED counts as a delivery', () => ({ outcome: 'ACCEPTED', messageLogId: null, retryable: false, invalidToken: false }), 2],
    ['SUPPRESSED is not a delivery', () => ({ outcome: 'SUPPRESSED', retryable: false, invalidToken: false }), 0],
    ['FAILED not retryable is not a delivery', () => ({ outcome: 'FAILED', retryable: false, invalidToken: false }), 0],
    ['a queued answer is a normal answer and keeps the delivery count (owner down)', () => ({ queued: true, reason: 'PORT_NETWORK' }), 2],
    ['owner unavailable (no outbox) is not a delivery and never throws', () => { throw new PortUnavailableError('PORT_CIRCUIT_OPEN'); }, 0],
    ['a refused caller is not a delivery and never throws', () => { throw new PortError(403, 'DIRECT_SEND_CALLER_NOT_ALLOWED'); }, 0],
    ['op not wired is not a delivery and never throws', () => { throw new PortError(501, 'PORT_OP_NOT_WIRED'); }, 0],
  ];
  it.each(rows)('%s', async (_n, answer, deliveries) => {
    const { svc, hub, calls, devices } = harness({ env: REMOTE, answer });
    const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(deliveries);
    expect(r.decision.action).toBe('SEND');
    expect(hub.send).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
    expect(devices.updateMany).not.toHaveBeenCalled(); // no dead-token signal in these answers
  });
  it('a refusal logs purpose and code only: no device token, sub, body or key', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc } = harness({ env: REMOTE, answer: () => { throw new PortError(403, 'DIRECT_SEND_CALLER_NOT_ALLOWED'); } });
    await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    const lines = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('purpose=PUSH_PASSPORT_LINK');
    expect(lines).toContain('DIRECT_SEND_CALLER_NOT_ALLOWED');
    for (const s of ['tok-1', 'tok-2', SUB, REF, 'Kiorly']) expect(lines).not.toContain(s);
  });
});

describe('REMOTE: invalidToken revokes exactly the one DeviceToken row (and no other)', () => {
  it('revokes d1 by id when the owner reports its token dead; d2 stays live; an already revoked row keeps its earlier stamp', async () => {
    const pre = new Date('2026-12-01T00:00:00Z');
    const { svc, devices, calls, hub } = harness({
      env: REMOTE, devs: [{ id: 'd1', token: 'tok-1' }, { id: 'd2', token: 'tok-2' }], preRevoked: [{ id: 'd3', token: 'tok-3' }],
      answer: ([input]) => ((input.targets as { value: string }[])[0]!.value === 'tok-1' ? { outcome: 'FAILED', retryable: false, invalidToken: true } : SENT),
    });
    const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(1); // only d2 was delivered
    expect(calls).toHaveLength(2); // d3 is already revoked and is not even fetched
    expect(hub.send).not.toHaveBeenCalled();
    expect(devices.updateMany).toHaveBeenCalledTimes(1);
    expect(devices.updateMany.mock.calls[0]![0]).toEqual({ where: { id: 'd1', sub: 'sub-1', revokedAt: null }, data: { revokedAt: expect.any(Date) } }); // IR F2: revoke by id is subject-scoped
    const byId = Object.fromEntries(devices.rows.map((x) => [x.id, x]));
    expect(byId.d1!.revokedAt).toBeInstanceOf(Date);
    expect(byId.d2!.revokedAt).toBeNull();
    expect(byId.d3!.revokedAt).toEqual(pre);
  });
  it('does not revoke on SENT, SUPPRESSED or queued', async () => {
    for (const answer of [() => SENT, () => ({ outcome: 'SUPPRESSED' }), () => ({ queued: true, reason: 'PORT_NETWORK' })]) {
      const { svc, devices } = harness({ env: REMOTE, answer });
      await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
      expect(devices.updateMany).not.toHaveBeenCalled();
    }
  });
});

describe('IR B2: owner failure on the device read or revoke never loses a push as DUPLICATE or drops remaining devices', () => {
  it('a failed devicesByIds creates no SENT claim; after recovery the retry still delivers both devices', async () => {
    const h = harness({ env: REMOTE, owner: { devicesDown: true } });
    await expect(h.svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at)).rejects.toMatchObject({ status: 503, code: 'OWNER_PORT_UNAVAILABLE' });
    expect(h.dedupe.create).not.toHaveBeenCalled(); // the read runs before the claim: nothing is recorded as sent
    expect(h.calls).toHaveLength(0);
    h.setDevicesDown(false);
    const r = await h.svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.decision.action).toBe('SEND');
    expect(r.deliveries).toBe(2);
    expect(h.calls).toHaveLength(2);
  });
  it('a failed revokeById on one dead token does not stop the remaining bound devices from being sent', async () => {
    const h = harness({
      env: REMOTE, owner: { revokeDown: true },
      answer: ([input]) => ((input.targets as { value: string }[])[0]!.value === 'tok-1' ? { outcome: 'FAILED', retryable: false, invalidToken: true } : SENT),
    });
    const r = await h.svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(1);
    expect(h.calls).toHaveLength(2); // d2 was still attempted after d1's revoke failed
    expect(h.calls[1]![0].targets).toEqual([{ channel: 'PUSH', kind: 'DEVICE_TOKEN', value: 'tok-2' }]);
  });
});

describe('REMOTE with the real PortClients: owner down is a queued answer, no throw, deliveries unchanged', () => {
  it('queues one durable hour-tier row per device by key and counts every device as today', async () => {
    const d = deps('PHARMACY_RECEIPT', [{ id: 'd1', token: 'tok-1' }, { id: 'd2', token: 'tok-2' }]);
    const enqueue = jest.fn(async (_p: unknown, _i: unknown) => undefined);
    const transport = { call: jest.fn(async () => { throw new PortUnavailableError('PORT_NETWORK'); }) };
    const ports = new PortClients({ get: () => async () => ({}) } as never, new MemoryPortStateStore() as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
    ports.env = REMOTE;
    const direct = new DirectSendService(d.hub as never, ports as never);
    direct.env = REMOTE;
    const svc = new LinkNotificationService(d.prisma as never, d.hub as never, DEFAULT_PREFS, direct, d.registry as never);
    const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(2);
    expect(d.hub.send).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[0]![1]).toMatchObject({ type: 'svc.port.notify.sendDirect:hour', dedupeKey: expect.stringMatching(/^svc\.port:notify\.sendDirect:plink:[0-9a-f]{40}:d1$/) });
    expect(enqueue.mock.calls[1]![1]).toMatchObject({ type: 'svc.port.notify.sendDirect:hour', dedupeKey: expect.stringMatching(/^svc\.port:notify\.sendDirect:plink:[0-9a-f]{40}:d2$/) });
    expect(d.devices.updateMany).not.toHaveBeenCalled();
  });
});

describe('REMOTE: a refused data payload is a Marketplace-side refusal, not a send', () => {
  it('an extra data key fails assertSendDirectInput inside the helper: typed result, no port call, no hub call', async () => {
    const hub = { send: jest.fn(), channelMode: () => 'mock' };
    const sendDirect = jest.fn();
    const svc = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
    svc.env = REMOTE;
    const msg: DirectSendMessage = { channel: 'PUSH', sub: SUB, to: 'tok-1', templateId: 'RECORD_UPDATE', locale: 'en', body: 'You have a new update. Open Kiorly to view it.', subject: 'Kiorly', data: { i: REF, v: 1, collapseId: 'kx:0123456789abcdef', resultId: 'r1' }, messageClass: 'TRANSACTIONAL' };
    expect(await svc.send({ site: 'PUSH_PASSPORT_LINK', key: 'plink:0123456789abcdef0123456789abcdef01234567:d1', msg })).toEqual({ ok: false, error: 'DIRECT_SEND_BAD_INPUT' });
    expect(sendDirect).not.toHaveBeenCalled();
    expect(hub.send).not.toHaveBeenCalled();
  });
});

describe('the neutral-payload violation path is unchanged and runs before any send', () => {
  it('a violating payload is refused with PAYLOAD_NOT_NEUTRAL and neither the hub nor the port is called', async () => {
    const spy = jest.spyOn(policyCore, 'lockScreenViolations').mockReturnValue(['data field not allowed: resultId']);
    try {
      const { svc, hub, sendDirect, dedupe } = harness({ env: REMOTE });
      let err: unknown;
      try { await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at); } catch (e) { err = e; }
      expect(err).toBeDefined();
      expect(codeOf(err)).toBe('PAYLOAD_NOT_NEUTRAL');
      expect(statusOf(err)).toBe(400);
      expect(spy).toHaveBeenCalled();
      expect(hub.send).not.toHaveBeenCalled();
      expect(sendDirect).not.toHaveBeenCalled();
      expect(dedupe.create).toHaveBeenCalledTimes(1); // claim-first stays: the dedupe row is SENT before the payload check, as today
    } finally { spy.mockRestore(); }
  });
});

describe('DI: PassportV3G4Module provides DirectSendService and resolves PortClients from the container', () => {
  const FLAG = 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE';
  const prev = process.env[FLAG];
  beforeEach(() => { process.env[FLAG] = 'true'; });
  afterEach(() => { if (prev === undefined) delete process.env[FLAG]; else process.env[FLAG] = prev; });

  it('PassportV3G4Module lists DirectSendService as a provider and does not import ServicePortsModule', () => {
    const src = readFileSync(resolve(__dirname, 'passport-v3-g4.module.ts'), 'utf8');
    expect(src).toMatch(/providers: \[[^\]]*LinkNotificationService[^\]]*DirectSendService/);
    expect(src).not.toMatch(/ServicePortsModule/);
  });

  it('boots without ServicePortsModule in the feature module; the real module graph crosses to notify.sendDirect and never the hub', async () => {
    const d = deps('PHARMACY_RECEIPT', [{ id: 'd1', token: 'tok-1' }, { id: 'd2', token: 'tok-2' }]);
    const calls: Call[] = [];
    const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => { calls.push([input, opts]); return SENT; });
    const fakePorts = { get: () => ({ sendDirect }) };
    @Module({ providers: [{ provide: PortClients, useValue: fakePorts }], exports: [PortClients] })
    class PortsHost {}
    @Module({ providers: [DirectSendService, LinkNotificationService, { provide: CommsDeviceRegistry, useValue: d.registry }, { provide: MessagingHub, useValue: d.hub }, { provide: PrismaService, useValue: d.prisma }, { provide: NotificationPreferenceReads, useValue: DEFAULT_PREFS }] })
    class LinkLike {}
    const mod = await Test.createTestingModule({ imports: [PortsHost, LinkLike] }).compile();
    await mod.init();
    try {
      const direct = mod.get(DirectSendService);
      expect(direct.isRemote('PUSH_PASSPORT_LINK')).toBe(true);
      const svc = mod.get(LinkNotificationService);
      const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
      expect(r.deliveries).toBe(2);
      expect(d.hub.send).not.toHaveBeenCalled();
      expect(calls).toHaveLength(2);
      expect(calls.map(([, o]) => o.idempotencyKey.split(':')[0])).toEqual(['plink', 'plink']);
      for (const [input] of calls) expect(() => assertSendDirectInput(input)).not.toThrow();
    } finally { await mod.close(); }
  });

  it('without any PortClients in the container (the monolith) a REMOTE flag is a typed refusal, never a hub call', async () => {
    const d = deps('PHARMACY_RECEIPT', [{ id: 'd1', token: 'tok-1' }]);
    const svc = new LinkNotificationService(d.prisma as never, d.hub as never, DEFAULT_PREFS, undefined, d.registry as never);
    const r = await svc.plan({ sub: SUB, ref: REF, locale: 'en', at }, at);
    expect(r.deliveries).toBe(0);
    expect(d.hub.send).not.toHaveBeenCalled();
  });
});
