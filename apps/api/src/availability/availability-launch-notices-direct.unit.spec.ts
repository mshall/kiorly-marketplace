/**
 * P12-02-5a slice 2, site 2: `availability/availability.service.ts` `sendLaunchNotices` (AVAILABILITY_NOTICE) through `DirectSendService` (merged in PR 646).
 * Plan: Clinic `_docs/separation/P12_02_5A_5D_MARKETPLACE_SWAP_PLAN_2026-12-27.md` sections 4.2 and 7.
 * The LOCAL parity oracle is `src/direct-send-local-golden.unit.spec.ts` (unchanged, still green); this file pins the helper wiring and the REMOTE behaviour.
 * FIXTURE_TESTED, synthetic contacts only (example.com, reserved numbers). Server/owner are fakes; nothing is sent, nothing is deployed.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { encryptField } from '@kiorly/platform/common/crypto';
import { PROVIDER_DIRECTORY_READS } from '@kiorly/platform/common/ports/owner-reads.port';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { MarketService } from '@kiorly/platform/market/market-public';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  MemoryPortStateStore, PortClients, PortError, PortUnavailableError, assertSendDirectInput, sendDirectHashBody,
} from '@kiorly/platform/service-ports/service-ports-public';
import { DIRECT_KEY_MAX, DirectSendService } from '../common/ports/direct-send.service';
import { AvailabilityService } from './availability.service';
import { LAUNCH_NOTICE_PROPOSED, normalizeContact } from './launch-interest';

const REMOTE = { SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'true' } as NodeJS.ProcessEnv;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:_.-]{7,119}$/;
type Call = [Record<string, unknown>, { idempotencyKey: string; tier?: string; queue?: boolean }];
interface Row { id: string; contactKind: 'EMAIL' | 'PHONE'; contactEnc: string; locale: string }

const rowsOf = (): Row[] => [
  { id: 'l1', contactKind: 'EMAIL', contactEnc: encryptField('a@example.com'), locale: 'en' },
  { id: 'l2', contactKind: 'PHONE', contactEnc: encryptField('+201000000001'), locale: 'ar' },
  { id: 'l3', contactKind: 'EMAIL', contactEnc: encryptField('c@example.com'), locale: 'ar' },
];
const codeOf = (e: unknown): string => ((e as { getResponse?: () => { code?: string } }).getResponse?.().code ?? (e as { code?: string }).code ?? '');
const statusOf = (e: unknown): number => (e as { getStatus?: () => number }).getStatus?.() ?? 0;
const sent = (channel: 'EMAIL' | 'SMS' = 'EMAIL', id = 'ml_1') => ({ outcome: 'SENT', channel, messageLogId: id, retryable: false, invalidToken: false });

const build = (o: {
  env?: NodeJS.ProcessEnv; rows?: Row[]; hubAnswer?: (m: Record<string, unknown>) => unknown; hubMode?: string | ((ch: string) => string);
  answer?: (c: Call, n: number) => unknown; failNextUpdate?: number;
} = {}) => {
  let rows = o.rows ?? rowsOf();
  let failUpdates = o.failNextUpdate ?? 0;
  const updates: { where: { id: string }; data: { notifiedAt: Date } }[] = [];
  const finds: unknown[] = [];
  const prisma = { launchInterest: {
    findMany: jest.fn(async (a: unknown) => { finds.push(a); return rows; }),
    update: jest.fn(async (a: { where: { id: string }; data: { notifiedAt: Date } }) => {
      if (failUpdates > 0) { failUpdates--; throw new Error('db unavailable after the owner accepted'); }
      updates.push(a); rows = rows.filter((r) => r.id !== a.where.id); return {};
    }),
  } };
  const mode = typeof o.hubMode === 'function' ? o.hubMode : () => o.hubMode ?? 'mock';
  const hub = { send: jest.fn(async (m: Record<string, unknown>) => (o.hubAnswer ? o.hubAnswer(m) : { ok: true })), channelMode: (ch: string) => mode(ch) };
  const calls: Call[] = [];
  let n = 0;
  const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => {
    calls.push([input, opts]); n++;
    if (o.answer) return o.answer([input, opts], n);
    const ch = (input.targets as { channel: 'EMAIL' | 'SMS' }[])[0]!.channel;
    return sent(ch, `ml_${n}`);
  });
  const direct = new DirectSendService(hub as never, { get: () => ({ sendDirect }) } as never);
  direct.env = o.env ?? {};
  const svc = new AvailabilityService(prisma as never, {} as never, {} as never, {} as never, hub as never, direct);
  jest.spyOn(svc, 'decide').mockResolvedValue({ bookingOpen: true, state: 'LIVE' } as never);
  const audits: unknown[][] = [];
  (svc as unknown as { audit: (...a: unknown[]) => Promise<void> }).audit = async (...a) => { audits.push(a); };
  return { svc, hub, calls, sendDirect, updates, audits, prisma, finds, getRows: () => rows };
};

const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; return null; } catch (e) { return e; } };
afterEach(() => { jest.restoreAllMocks(); });

describe('LOCAL through the helper is the hub, unchanged (flag off, false, or purpose forced local)', () => {
  it('flag off: the hub receives exactly the three objects built today; no port call; { sent, failed } shape unchanged', async () => {
    const h = build({ env: {}, hubAnswer: (_m) => ({ ok: true }) });
    const r = await h.svc.sendLaunchNotices('actor-1', 'eg', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 3, failed: 0, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(h.sendDirect).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(0);
    expect(h.hub.send).toHaveBeenCalledTimes(3);
    expect(h.hub.send.mock.calls.map((c) => c[0])).toEqual([
      { channel: 'EMAIL', to: 'a@example.com', templateId: 'launch_notice_v1_proposed', locale: 'en', body: LAUNCH_NOTICE_PROPOSED.en, subject: 'Kiorly', market: 'EG', messageClass: 'TRANSACTIONAL' },
      { channel: 'SMS', to: '+201000000001', templateId: 'launch_notice_v1_proposed', locale: 'ar', body: LAUNCH_NOTICE_PROPOSED.ar, subject: 'Kiorly', market: 'EG', messageClass: 'TRANSACTIONAL' },
      { channel: 'EMAIL', to: 'c@example.com', templateId: 'launch_notice_v1_proposed', locale: 'ar', body: LAUNCH_NOTICE_PROPOSED.ar, subject: 'Kiorly', market: 'EG', messageClass: 'TRANSACTIONAL' },
    ]);
    expect(h.updates.map((u) => u.where.id)).toEqual(['l1', 'l2', 'l3']);
    expect(h.audits).toEqual([['actor-1', 'availability.launch_notices', 'EG', { service: 'any', messageClass: 'TRANSACTIONAL', sent: 3, failed: 0 }]]);
  });
  it.each([[{ SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE: 'false' }], [{ ...REMOTE, SEPARATION_NOTIFY_SENDDIRECT_LOCAL_PURPOSES: 'AVAILABILITY_NOTICE' }]])('explicit false / purpose forced local stays on the hub (%j)', async (env) => {
    const h = build({ env: env as NodeJS.ProcessEnv });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toMatchObject({ dryRun: false, sent: 3, failed: 0 });
    expect(h.sendDirect).not.toHaveBeenCalled();
    expect(h.hub.send).toHaveBeenCalledTimes(3);
  });
  it('a throwing hub is a failure (no notifiedAt) and MARKETING passes through unchanged when LOCAL', async () => {
    const h = build({ env: {}, hubAnswer: () => { throw new Error('boom'); } });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false, messageClass: 'MARKETING' });
    expect(r).toMatchObject({ dryRun: false, sent: 0, failed: 3, messageClass: 'MARKETING' });
    expect(h.updates).toHaveLength(0);
    expect(h.hub.send.mock.calls.every((c) => (c[0] as { messageClass?: string }).messageClass === 'MARKETING')).toBe(true);
  });
});

describe('REMOTE: the owner contract accepts the built input for e-mail and SMS; the hub is never called', () => {
  it('email target EMAIL, phone target SMS/PHONE_E164 (not a bare recipient); market cc; key and notice tier; TRANSACTIONAL pinned', async () => {
    const h = build({ env: REMOTE });
    const r = await h.svc.sendLaunchNotices('actor-1', 'eg', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 3, failed: 0, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(h.hub.send).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(3);
    expect(h.calls.map(([, o]) => o)).toEqual([
      { idempotencyKey: 'launch-notice:l1', tier: 'notice' }, { idempotencyKey: 'launch-notice:l2', tier: 'notice' }, { idempotencyKey: 'launch-notice:l3', tier: 'notice' },
    ]);
    for (const [input] of h.calls) { expect(() => assertSendDirectInput(input)).not.toThrow(); expect(input).not.toHaveProperty('recipient'); expect(input).toMatchObject({ purpose: 'AVAILABILITY_NOTICE', templateId: 'launch_notice_v1_proposed', subject: 'Kiorly', market: 'EG', messageClass: 'TRANSACTIONAL' }); }
    expect(h.calls[0]![0]).toMatchObject({ locale: 'en', body: LAUNCH_NOTICE_PROPOSED.en, targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: 'a@example.com' }] });
    expect(h.calls[1]![0]).toMatchObject({ locale: 'ar', body: LAUNCH_NOTICE_PROPOSED.ar, targets: [{ channel: 'SMS', kind: 'PHONE_E164', value: '+201000000001' }] });
    expect(h.calls[2]![0]).toMatchObject({ locale: 'ar', body: LAUNCH_NOTICE_PROPOSED.ar, targets: [{ channel: 'EMAIL', kind: 'EMAIL', value: 'c@example.com' }] });
    expect(h.updates.map((u) => u.where.id)).toEqual(['l1', 'l2', 'l3']);
    expect(h.audits).toEqual([['actor-1', 'availability.launch_notices', 'EG', { service: 'any', messageClass: 'TRANSACTIONAL', sent: 3, failed: 0 }]]);
  });
  it('the site market wins: a notice for SA carries market SA', async () => {
    const h = build({ env: REMOTE });
    await h.svc.sendLaunchNotices('actor-1', 'sa', { dryRun: false });
    expect(h.calls).toHaveLength(3);
    expect(h.hub.send).not.toHaveBeenCalled();
    for (const [input] of h.calls) { expect(() => assertSendDirectInput(input)).not.toThrow(); expect(input.market).toBe('SA'); }
  });
});

describe('F-2: a MARKETING launch notice never crosses the owner port', () => {
  it('flag ON + MARKETING: typed 409 LAUNCH_NOTICE_MARKETING_NOT_REMOTE before the loop; nothing sent, nothing marked, no audit', async () => {
    const h = build({ env: REMOTE });
    const err = await caught(h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false, messageClass: 'MARKETING' }));
    expect(err).not.toBeNull();
    expect(codeOf(err)).toBe('LAUNCH_NOTICE_MARKETING_NOT_REMOTE');
    expect(statusOf(err)).toBe(409);
    expect(h.sendDirect).not.toHaveBeenCalled();
    expect(h.hub.send).not.toHaveBeenCalled();
    expect(h.updates).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
    expect(h.getRows()).toHaveLength(3);
  });
  it('flag OFF + MARKETING: today\'s path unchanged (hub receives MARKETING, marked sent)', async () => {
    const h = build({ env: {} });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false, messageClass: 'MARKETING' });
    expect(r).toMatchObject({ dryRun: false, sent: 3, failed: 0, messageClass: 'MARKETING' });
    expect(h.hub.send).toHaveBeenCalledTimes(3);
    expect(h.sendDirect).not.toHaveBeenCalled();
    expect(h.hub.send.mock.calls.every((c) => (c[0] as { messageClass?: string }).messageClass === 'MARKETING')).toBe(true);
    expect(h.updates).toHaveLength(3);
  });
  it('flag ON + MARKETING + dry run: the dry run answer is unchanged, no throw, nothing sent', async () => {
    const h = build({ env: REMOTE });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { messageClass: 'MARKETING' });
    expect(r).toMatchObject({ dryRun: true, wouldSend: 3, messageClass: 'MARKETING', hubAvailable: true });
    expect(h.sendDirect).not.toHaveBeenCalled();
    expect(h.hub.send).not.toHaveBeenCalled();
  });
  it('purpose forced LOCAL keeps MARKETING on today\'s hub path even with the flag on', async () => {
    const h = build({ env: { ...REMOTE, SEPARATION_NOTIFY_SENDDIRECT_LOCAL_PURPOSES: 'AVAILABILITY_NOTICE' } });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false, messageClass: 'MARKETING' });
    expect(r).toMatchObject({ dryRun: false, sent: 3, failed: 0, messageClass: 'MARKETING' });
    expect(h.sendDirect).not.toHaveBeenCalled();
    expect(h.hub.send).toHaveBeenCalledTimes(3);
  });
});

describe('REMOTE: owner answers — sent, failed, queued', () => {
  it('queued per row: not sent, not failed, no notifiedAt; counted in the additive queued field and the audit; nothing thrown', async () => {
    const h = build({ env: REMOTE, answer: () => ({ queued: true, reason: 'PORT_NETWORK' }) });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 0, failed: 0, queued: 3, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(h.updates).toHaveLength(0);
    expect(h.hub.send).not.toHaveBeenCalled();
    expect(h.audits).toEqual([['actor-1', 'availability.launch_notices', 'EG', { service: 'any', messageClass: 'TRANSACTIONAL', sent: 0, failed: 0, queued: 3 }]]);
  });
  it('mixed answers: SENT marks and counts; queued is held back; FAILED and SUPPRESSED count failed', async () => {
    const answers = [sent('EMAIL', 'ml_1'), { queued: true, reason: 'PORT_NETWORK' }, { outcome: 'FAILED', retryable: true }];
    const h = build({ env: REMOTE, answer: (_c, n) => answers[n - 1] });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 1, failed: 1, queued: 1, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(h.updates.map((u) => u.where.id)).toEqual(['l1']);
    expect(h.getRows().map((x) => x.id)).toEqual(['l2', 'l3']);
    expect(h.audits[0]![3]).toEqual({ service: 'any', messageClass: 'TRANSACTIONAL', sent: 1, failed: 1, queued: 1 });
    const s = build({ env: REMOTE, answer: () => ({ outcome: 'SUPPRESSED' }) });
    const rs = await s.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(rs).toEqual({ dryRun: false, sent: 0, failed: 3, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(s.updates).toHaveLength(0);
  });
  it('typed refusals from the helper (403 caller not allowed) count failed, never sent; nothing thrown', async () => {
    const h = build({ env: REMOTE, answer: () => { throw new PortError(403, 'DIRECT_SEND_CALLER_NOT_ALLOWED'); } });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 0, failed: 3, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(h.updates).toHaveLength(0);
  });
  it('the old .catch(() => ({ ok: false })) stays as the last line of defence: an unexpected throw from the helper counts failed', async () => {
    const h = build({ env: REMOTE });
    (h.svc as unknown as { direct: { send: () => Promise<unknown> } }).direct.send = async () => { throw new Error('unexpected boom'); };
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 0, failed: 3, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(h.updates).toHaveLength(0);
  });
});

describe('REMOTE with the real PortClients: owner down queues every row in the notice tier by key; no notifiedAt, no throw', () => {
  it('queued === rows, attempted through the outbox once per row, hub untouched', async () => {
    const base = build({ env: REMOTE });
    const hub = { send: jest.fn(), channelMode: () => 'mock' };
    const enqueue = jest.fn(async (_p: unknown, _i: unknown) => undefined);
    const transport = { call: jest.fn(async () => { throw new PortUnavailableError('PORT_NETWORK'); }) };
    const ports = new PortClients({ get: () => async () => ({}) } as never, new MemoryPortStateStore() as never, transport as never, { enqueue, register: () => undefined } as never, {} as never);
    ports.env = REMOTE;
    const direct = new DirectSendService(hub as never, ports as never);
    direct.env = REMOTE;
    const svc = new AvailabilityService({ launchInterest: { findMany: async () => rowsOf(), update: jest.fn(async () => ({})) } } as never, {} as never, {} as never, {} as never, hub as never, direct);
    jest.spyOn(svc, 'decide').mockResolvedValue({ bookingOpen: true, state: 'LIVE' } as never);
    (svc as unknown as { audit: (...a: unknown[]) => Promise<void> }).audit = async () => undefined;
    const r = await svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 0, failed: 0, queued: 3, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(hub.send).not.toHaveBeenCalled();
    expect(base.hub.send).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(enqueue.mock.calls.map((c) => (c[1] as { dedupeKey: string }).dedupeKey)).toEqual([
      'svc.port:notify.sendDirect:launch-notice:l1', 'svc.port:notify.sendDirect:launch-notice:l2', 'svc.port:notify.sendDirect:launch-notice:l3',
    ]);
    for (const c of enqueue.mock.calls) expect(c[1]).toMatchObject({ type: 'svc.port.notify.sendDirect:notice' });
  });
});

describe('F-3 (BC-2): a re-run of the same route never sends a second time', () => {
  it('BC-2 hash excludes issuedAt: the same request five minutes later hashes identically and is still contract-valid', () => {
    const h = build({ env: REMOTE });
    return (async () => {
      await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
      const input: Record<string, unknown> = h.calls[0]![0];
      const now = Date.now();
      const a: Record<string, unknown> = { ...input, issuedAt: new Date(now - 5 * 60_000).toISOString() };
      const b: Record<string, unknown> = { ...input, issuedAt: new Date(now - 60_000).toISOString() };
      expect(a.issuedAt).not.toBe(b.issuedAt);
      expect(() => assertSendDirectInput(a)).not.toThrow();
      expect(() => assertSendDirectInput(b)).not.toThrow();
      expect(sendDirectHashBody(a)).toBe(sendDirectHashBody(b));
      expect(sendDirectHashBody({ ...a, body: `${String(a.body)} ` })).not.toBe(sendDirectHashBody(a)); // any other field still changes the hash
    })();
  });
  it('crash after the owner accepted, before notifiedAt: the re-run replays the stored answer with the same key and sets notifiedAt; the owner sends once', async () => {
    const owner = new Map<string, unknown>();
    let ownerSends = 0;
    let portCalls = 0;
    const h = build({ env: REMOTE, failNextUpdate: 1, answer: ([input, opts]) => {
      portCalls++;
      const k = opts.idempotencyKey;
      if (owner.has(k)) return owner.get(k); // same key, same hash (issuedAt excluded): the owner replays the stored answer
      ownerSends++;
      const a = sent((input.targets as { channel: 'EMAIL' | 'SMS' }[])[0]!.channel, `ml_${ownerSends}`);
      owner.set(k, a);
      return a;
    } });
    await expect(h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false })).rejects.toThrow('db unavailable');
    expect(h.getRows()).toHaveLength(3);
    expect(h.updates).toHaveLength(0);
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 3, failed: 0, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(portCalls).toBe(4); // l1 was attempted twice (second time a replay), l2 and l3 once
    expect(ownerSends).toBe(3); // one logical send per row: no second send for l1
    expect(h.calls.map(([, o]) => o.idempotencyKey)).toEqual(['launch-notice:l1', 'launch-notice:l1', 'launch-notice:l2', 'launch-notice:l3']);
    expect(h.updates.map((u) => u.where.id)).toEqual(['l1', 'l2', 'l3']);
  });
});

describe('sandbox rule and key shape', () => {
  it('mock-only rule is still enforced with the flag on: a live SMS or EMAIL channel refuses LAUNCH_NOTICE_MOCK_ONLY before any send', async () => {
    for (const live of ['SMS', 'EMAIL']) {
      const h = build({ env: REMOTE, hubMode: (ch) => (ch === live ? 'live' : 'mock') });
      const err = await caught(h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false }));
      expect(codeOf(err)).toBe('LAUNCH_NOTICE_MOCK_ONLY');
      expect(statusOf(err)).toBe(409);
      expect(h.sendDirect).not.toHaveBeenCalled();
      expect(h.updates).toHaveLength(0);
    }
  });
  it('500 rows: 500 distinct keys, each valid alphabet and at most 120 characters; every input accepted by the contract', async () => {
    const rows: Row[] = Array.from({ length: 500 }, (_, i) => (i % 2 === 0
      ? { id: `launch${String(i).padStart(6, '0')}`, contactKind: 'EMAIL' as const, contactEnc: encryptField(`u${i}@example.com`), locale: 'en' }
      : { id: `launch${String(i).padStart(6, '0')}`, contactKind: 'PHONE' as const, contactEnc: encryptField(`+201${String(i).padStart(9, '0')}`), locale: 'ar' }));
    const h = build({ env: REMOTE, rows });
    const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toMatchObject({ dryRun: false, sent: 500, failed: 0 });
    expect(h.calls).toHaveLength(500);
    const keys = h.calls.map(([, o]) => o.idempotencyKey);
    expect(new Set(keys).size).toBe(500);
    for (let i = 0; i < 500; i++) {
      expect(keys[i]).toBe(`launch-notice:launch${String(i).padStart(6, '0')}`);
      expect(keys[i]!.length).toBeLessThanOrEqual(DIRECT_KEY_MAX);
      expect(keys[i]).toMatch(KEY_RE);
      expect(() => assertSendDirectInput(h.calls[i]![0])).not.toThrow();
    }
  });
  it('an over-long or unsafe row id is shortened deterministically within the cap (same id -> same key)', async () => {
    const longId = 'r'.repeat(80);
    const mk = (id: string) => build({ env: REMOTE, rows: [{ id, contactKind: 'EMAIL', contactEnc: encryptField('a@example.com'), locale: 'en' }] });
    const h1 = mk(longId); await h1.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    const h2 = mk(longId); await h2.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    const h3 = mk('r'.repeat(79) + 'z'); await h3.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    const k1 = h1.calls[0]![1].idempotencyKey;
    expect(k1).toMatch(KEY_RE);
    expect(k1.length).toBeLessThanOrEqual(DIRECT_KEY_MAX);
    expect(k1).toMatch(/^launch-notice:h[0-9a-f]{16}$/);
    expect(k1).toBe(h2.calls[0]![1].idempotencyKey);
    expect(k1).not.toBe(h3.calls[0]![1].idempotencyKey);
    expect(() => assertSendDirectInput(h1.calls[0]![0])).not.toThrow();
  });
  it('every valid normalizeContact phone output (+20...) passes the owner E.164 check and reaches the SMS target normalised', async () => {
    const samples = ['01000000001', '+201000000001', '00201000000001', '010 0000 0001', '٠١٠٠٠٠٠٠٠٠١', '01200000002'];
    for (const raw of samples) {
      const c = normalizeContact(raw);
      expect(c).toEqual({ kind: 'PHONE', value: expect.stringMatching(/^\+201[0125]\d{8}$/) });
      // what the launch-interest row stores is the normalised value (cleanInterest stores c.contact), never the raw input
      const h = build({ env: REMOTE, rows: [{ id: 'p1', contactKind: 'PHONE', contactEnc: encryptField(c!.value), locale: 'ar' }] });
      const r = await h.svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
      expect(r).toMatchObject({ dryRun: false, sent: 1, failed: 0 });
      const input = h.calls[0]![0];
      expect(() => assertSendDirectInput(input)).not.toThrow();
      expect(input.targets).toEqual([{ channel: 'SMS', kind: 'PHONE_E164', value: c!.value }]);
    }
    expect(samples.map((s) => normalizeContact(s)!.value)).toContain('+201000000001');
    expect(samples.map((s) => normalizeContact(s)!.value)).toContain('+201200000002');
  });
});

describe('DI: AvailabilityModule provides DirectSendService and resolves PortClients from the container', () => {
  const FLAG = 'SEPARATION_PORT_NOTIFY_SENDDIRECT_REMOTE';
  const prev = process.env[FLAG];
  beforeEach(() => { process.env[FLAG] = 'true'; });
  afterEach(() => { if (prev === undefined) delete process.env[FLAG]; else process.env[FLAG] = prev; });

  it('AvailabilityModule lists DirectSendService as a provider and does not import ServicePortsModule', () => {
    const src = readFileSync(resolve(__dirname, 'availability.module.ts'), 'utf8');
    expect(src).toMatch(/providers: \[[^\]]*DirectSendService[^\]]*AvailabilityService/);
    expect(src).not.toMatch(/ServicePortsModule/);
  });

  it('boots without ServicePortsModule in the feature module; the real module graph crosses to notify.sendDirect and never the hub', async () => {
    const rows = rowsOf();
    const updates: string[] = [];
    const prisma = { launchInterest: { findMany: async () => rows, update: async (a: { where: { id: string } }) => { updates.push(a.where.id); return {}; } } };
    const hub = { send: jest.fn(async () => ({ ok: true })), channelMode: () => 'mock' };
    const calls: Call[] = [];
    const sendDirect = jest.fn(async (input: Record<string, unknown>, opts: Call[1]) => { calls.push([input, opts]); return sent((input.targets as { channel: 'EMAIL' | 'SMS' }[])[0]!.channel, 'ml_di'); });
    const fakePorts = { get: () => ({ sendDirect }) };
    @Module({ providers: [{ provide: PortClients, useValue: fakePorts }], exports: [PortClients] })
    class PortsHost {}
    @Module({ providers: [
      DirectSendService, AvailabilityService,
      { provide: PrismaService, useValue: prisma }, { provide: FlagsService, useValue: {} }, { provide: MarketService, useValue: {} },
      { provide: PROVIDER_DIRECTORY_READS, useValue: {} }, { provide: MessagingHub, useValue: hub },
    ] })
    class AvailabilityLike {}
    const mod = await Test.createTestingModule({ imports: [PortsHost, AvailabilityLike] }).compile();
    await mod.init();
    try {
      const direct = mod.get(DirectSendService);
      expect(direct.isRemote('AVAILABILITY_NOTICE')).toBe(true);
      const svc = mod.get(AvailabilityService);
      jest.spyOn(svc, 'decide').mockResolvedValue({ bookingOpen: true, state: 'LIVE' } as never);
      (svc as unknown as { audit: (...a: unknown[]) => Promise<void> }).audit = async () => undefined;
      const r = await svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
      expect(r).toMatchObject({ dryRun: false, sent: 3, failed: 0 });
      expect(hub.send).not.toHaveBeenCalled();
      expect(calls).toHaveLength(3);
      expect(calls.map(([, o]) => o.idempotencyKey)).toEqual(['launch-notice:l1', 'launch-notice:l2', 'launch-notice:l3']);
      for (const [input] of calls) expect(() => assertSendDirectInput(input)).not.toThrow();
      expect(updates).toEqual(['l1', 'l2', 'l3']);
    } finally { await mod.close(); }
  });

  it('without any PortClients in the container (the monolith) a REMOTE flag is a typed refusal, never a hub call: rows count failed, nothing marked', async () => {
    const hub = { send: jest.fn(async () => ({ ok: true })), channelMode: () => 'mock' };
    const updates: string[] = [];
    const prisma = { launchInterest: { findMany: async () => rowsOf(), update: async (a: { where: { id: string } }) => { updates.push(a.where.id); return {}; } } };
    const svc = new AvailabilityService(prisma as never, {} as never, {} as never, {} as never, hub as never);
    jest.spyOn(svc, 'decide').mockResolvedValue({ bookingOpen: true, state: 'LIVE' } as never);
    (svc as unknown as { audit: (...a: unknown[]) => Promise<void> }).audit = async () => undefined;
    const r = await svc.sendLaunchNotices('actor-1', 'EG', { dryRun: false });
    expect(r).toEqual({ dryRun: false, sent: 0, failed: 3, messageClass: 'TRANSACTIONAL', wording: 'PROPOSED' });
    expect(hub.send).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });
});
