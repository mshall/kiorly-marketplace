/**
 * P12-02-5b F3: a DETERMINISTIC fallback must not leave the inbound marker committed.
 * A retryable machine-reply failure then re-enters, and a duplicate after the machine reply stays deduped.
 * Synthetic ids only.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { AssistantOrchestrator } from './assistant.orchestrator';
import { emptyContext, type SessionContext } from './assistant.types';

const PHONE = '+201000000003';

function harness(remote = true) {
  const session = { id: 's1', state: 'GREETING', turns: 0, language: 'en' };
  let ctx: SessionContext = emptyContext();
  const prisma = {
    assistantSession: {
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
  const models = { get: jest.fn(async () => ({ mode: 'mock', name: 'down', step: async () => { throw new Error('model down'); }, lastUsage: () => ({ tokensIn: 0, tokensOut: 0, costMinor: 0 }) })) };
  const orch = new AssistantOrchestrator(
    prisma as never,
    { adapter: () => ({ mode: 'real' }) } as never,
    sessions as never,
    {} as never,
    { revokeAllPending: jest.fn(async () => undefined), revokeFor: jest.fn(async () => undefined) } as never,
    { isOpen: jest.fn(async () => false) } as never,
    { record: jest.fn(async () => undefined), releaseReservations: jest.fn(async () => undefined) } as never,
    { record: jest.fn(async () => undefined) } as never,
    { get: jest.fn(async () => ({ retentionDays: 30 })) } as never,
    models as never,
    { release: jest.fn(async () => undefined) } as never,
    { track: jest.fn(async () => undefined) } as never,
    { isRemote: jest.fn(() => remote), send: jest.fn(async () => ({ ok: true })) } as never,
    { recordUsage: jest.fn(async () => undefined) } as never,
  );
  const input = {
    inbound: { text: 'book me', providerRef: 'pref-f3', phone: PHONE },
    conversation: { id: 'conv1', phone: PHONE, locale: 'en' },
    profile: null,
    now: new Date('2026-12-28T00:00:00.000Z'),
  };
  return { orch, input, models, session: () => session, ctx: () => ctx };
}

describe('remote deterministic fallback retry', () => {
  it('a model failure releases the inbound marker so the retry enters the model again', async () => {
    const h = harness(true);
    await expect(h.orch.turn(h.input)).resolves.toBe('DETERMINISTIC');
    expect(h.session().turns).toBe(0);
    expect(h.ctx().lastProviderRef).toBeUndefined();
    await expect(h.orch.turn(h.input)).resolves.toBe('DETERMINISTIC');
    expect(h.models.get).toHaveBeenCalledTimes(2);
    expect(h.session().turns).toBe(0);
  });

  it('after the machine reply is accepted, the same provider ref is a duplicate', async () => {
    const h = harness(true);
    await expect(h.orch.turn(h.input)).resolves.toBe('DETERMINISTIC');
    await h.orch.commitDeterministicFallback(PHONE, h.input.inbound);
    expect(h.session().turns).toBe(1);
    expect(h.session().language).toBe('en');
    expect(h.ctx().lastProviderRef).toBe('pref-f3');
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    expect(h.models.get).toHaveBeenCalledTimes(1);
  });

  it('the hash window without a provider ref also re-enters after a released fallback', async () => {
    const h = harness(true);
    const bare = { ...h.input, inbound: { text: 'book me', phone: PHONE } };
    await expect(h.orch.turn(bare)).resolves.toBe('DETERMINISTIC');
    expect(h.ctx().lastInboundHash).toBeUndefined();
    await expect(h.orch.turn(bare)).resolves.toBe('DETERMINISTIC');
    expect(h.models.get).toHaveBeenCalledTimes(2);
  });

  it('a second inbound from the same phone does not steal the first fallback hold', async () => {
    const h = harness(true);
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    const gateB = new Promise<void>((resolve) => { releaseB = resolve; });
    let entered = 0;
    h.models.get.mockImplementation(async () => ({
      mode: 'mock',
      name: 'down',
      step: async () => {
        entered += 1;
        if (entered === 1) await gateA;
        else await gateB;
        throw new Error('model down');
      },
      lastUsage: () => ({ tokensIn: 0, tokensOut: 0, costMinor: 0 }),
    }));
    const second = { ...h.input, inbound: { text: 'book me too', providerRef: 'pref-f4', phone: PHONE } };
    const first = h.orch.turn(h.input);
    // The phone queue keeps the second turn out until the first turn returns.
    const queued = h.orch.turn(second);
    for (let n = 0; n < 20 && entered < 1; n++) await Promise.resolve();
    expect(entered).toBe(1);
    releaseA();
    await expect(first).resolves.toBe('DETERMINISTIC');
    expect(h.ctx().lastProviderRef).toBeUndefined();
    expect(h.session().turns).toBe(0);
    releaseB();
    await expect(queued).resolves.toBe('DETERMINISTIC');
    expect(h.models.get).toHaveBeenCalledTimes(2);
    await expect(h.orch.turn(h.input)).resolves.toBe('DETERMINISTIC');
    expect(h.models.get).toHaveBeenCalledTimes(3);
  });

  it('LOCAL still keeps the marker when the model falls back', async () => {
    const h = harness(false);
    await expect(h.orch.turn(h.input)).resolves.toBe('DETERMINISTIC');
    expect(h.session().turns).toBe(1);
    expect(h.ctx().lastProviderRef).toBe('pref-f3');
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    expect(h.models.get).toHaveBeenCalledTimes(1);
  });
});
