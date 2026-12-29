/**
 * P12-02-5b: a retryable remote assistant reply must stay unacknowledged, and the retry must send again
 * with the same idempotency key. A true duplicate after a successful send stays deduped.
 * Synthetic ids only.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { ApiError } from '@kiorly/platform/common/errors';
import { AssistantOrchestrator } from './assistant.orchestrator';
import { emptyContext, type SessionContext } from './assistant.types';

const PHONE = '+201000000002';

function harness(send: (key: string) => Promise<{ ok: boolean; error?: string; retryable?: boolean }>, remote = true) {
  const session = { id: 's1', state: 'GREETING', turns: 0, language: 'en' };
  let ctx: SessionContext = emptyContext();
  const keys: string[] = [];
  const audits: string[] = [];
  const prisma = {
    assistantSession: {
      update: jest.fn(async ({ data }: { data: { state: string; turns: number; language: string; context: SessionContext } }) => {
        session.state = data.state;
        session.turns = data.turns;
        session.language = data.language;
        ctx = structuredClone(data.context);
        return { ...session };
      }),
    },
  };
  const sessions = {
    load: jest.fn(async () => ({ session: { ...session }, ctx: structuredClone(ctx), created: false, expiredPrevious: null })),
    save: jest.fn(async (_id: string, patch: { state?: string; ctx?: SessionContext; turnsIncrement?: boolean; language?: string }) => {
      if (patch.state) session.state = patch.state;
      if (patch.language) session.language = patch.language;
      if (patch.ctx) ctx = structuredClone(patch.ctx);
      if (patch.turnsIncrement) session.turns += 1;
      return { ...session };
    }),
    addTurn: jest.fn(async () => ({ id: 't1' })),
  };
  const direct = {
    isRemote: jest.fn(() => remote),
    send: jest.fn(async (args: { key: string }) => {
      keys.push(args.key);
      return send(args.key);
    }),
  };
  const orch = new AssistantOrchestrator(
    prisma as never,
    { adapter: () => ({ mode: 'real' }) } as never,
    sessions as never,
    {} as never,
    { revokeAllPending: jest.fn(async () => undefined), revokeFor: jest.fn(async () => undefined) } as never,
    { isOpen: jest.fn(async () => false) } as never,
    { record: jest.fn(async () => undefined), releaseReservations: jest.fn(async () => undefined) } as never,
    { record: jest.fn(async (kind: string) => { audits.push(kind); }) } as never,
    { get: jest.fn(async () => ({ retentionDays: 30 })) } as never,
    {} as never,
    { release: jest.fn(async () => undefined) } as never,
    { track: jest.fn(async () => undefined) } as never,
    direct as never,
    { recordUsage: jest.fn(async () => undefined) } as never,
  );
  const input = {
    inbound: { text: 'menu', providerRef: 'pref1', phone: PHONE },
    conversation: { id: 'conv1', phone: PHONE, locale: 'en' },
    profile: null,
    now: new Date('2026-12-28T00:00:00.000Z'),
  };
  return { orch, input, keys, audits, session: () => session, ctx: () => ctx, direct };
}

describe('remote assistant reply retry', () => {
  it('a retryable owner failure rolls the inbound marker back and the retry sends the same key', async () => {
    let fail = true;
    const h = harness(async () => (fail ? { ok: false, error: 'OWNER_UNAVAILABLE' } : { ok: true }));
    await expect(h.orch.turn(h.input)).rejects.toBeInstanceOf(ApiError);
    expect(h.direct.send).toHaveBeenCalledTimes(1);
    expect(h.session().turns).toBe(0);
    expect(h.ctx().lastProviderRef).toBeUndefined();
    fail = false;
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    expect(h.keys).toHaveLength(2);
    expect(h.keys[0]).toBe(h.keys[1]);
    expect(h.keys[0]).toContain('wa-asst');
    expect(h.session().turns).toBe(1);
    expect(h.ctx().lastProviderRef).toBe('pref1');
  });

  it('a true duplicate after a successful send does not send again', async () => {
    const h = harness(async () => ({ ok: true }));
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    expect(h.direct.send).toHaveBeenCalledTimes(1);
    expect(h.audits).toContain('dedupe');
  });

  it('an unlisted owner code is retryable and does not acknowledge the inbound', async () => {
    const h = harness(async () => ({ ok: false, error: 'FUTURE_OWNER_CODE' }));
    await expect(h.orch.turn(h.input)).rejects.toMatchObject({ code: 'FUTURE_OWNER_CODE' });
    expect(h.session().turns).toBe(0);
    expect(h.ctx().lastProviderRef).toBeUndefined();
  });

  it('LOCAL still ignores a failed hub result', async () => {
    const h = harness(async () => ({ ok: false, error: 'OWNER_UNAVAILABLE' }), false);
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    expect(h.session().turns).toBe(1);
    expect(h.direct.send).toHaveBeenCalledTimes(1);
  });
});
