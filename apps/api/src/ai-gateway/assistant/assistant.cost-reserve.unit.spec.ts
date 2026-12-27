import { describe, expect, it } from '@jest/globals';
import { AssistantCostService } from './assistant.cost.service';
import { ASSISTANT_USAGE_STORE } from './assistant-usage-public';

/** AssistantUsageDaily is MARKETPLACE-owned (CP-16a): the service reaches it only through the owner port, resolved from the module graph. */
const ref = (usage: Record<string, unknown>) => ({ get: (token: unknown) => (token === ASSISTANT_USAGE_STORE ? usage : undefined) }) as never;

/**
 * Concurrent dim budget reservation: only one of two racing reserves may succeed
 * when the cap allows a single floor increment. Settlement must not double-count the estimate.
 */
describe('AssistantCostService.reserveDim (atomic)', () => {
  it('refuses a second concurrent reserve that would exceed the cap', async () => {
    let cost = 0;
    const prisma = {
      $queryRaw: async () => {
        const reserve = 100;
        const cap = 150;
        if (cost + reserve <= cap) {
          cost += reserve;
          return [{ costMinor: cost }];
        }
        return [];
      },
      $executeRaw: async () => {
        cost = Math.max(0, cost - 100);
        return 1;
      },
      assistantCostDimDaily: {
        update: async () => ({}),
      },
    };
    const audit = { record: async () => undefined };
    const hub = {};
    const svc = new AssistantCostService(prisma as never, audit as never, hub as never);

    const results = await Promise.all([
      svc.reserveDim({ market: 'EG', dim: 'TENANT', dimKey: 'sub:race', reserveMinor: 100, cap: 150 }),
      svc.reserveDim({ market: 'EG', dim: 'TENANT', dimKey: 'sub:race', reserveMinor: 100, cap: 150 }),
    ]);
    const ok = results.filter((r) => r.ok);
    const bad = results.filter((r) => !r.ok);
    expect(ok.length).toBe(1);
    expect(bad.length).toBe(1);
    expect(cost).toBe(100);
  });

  it('releaseDim returns unused estimate without going negative', async () => {
    let cost = 100;
    const prisma = {
      $queryRaw: async () => [],
      $executeRaw: async () => {
        cost = Math.max(0, cost - 40);
        return 1;
      },
      assistantCostDimDaily: { update: async () => ({}) },
    };
    const svc = new AssistantCostService(prisma as never, { record: async () => undefined } as never, {} as never);
    await svc.releaseDim({ market: 'EG', dim: 'FEATURE', dimKey: 'assistant.whatsapp', releaseMinor: 40 });
    expect(cost).toBe(60);
  });

  it('settles actual below estimate by releasing unused reservation (no double-count)', async () => {
    let cost = 100; // prior estimate hold
    const reservedDeltas: number[] = [];
    const released: number[] = [];
    const prisma = {
      $queryRaw: async (_strings: TemplateStringsArray, ...vals: unknown[]) => {
        // INSERT ... VALUES (day, market, dim, dimKey, 0, reserveMinor, ...)
        const reserve = Number(vals[5] ?? 0);
        reservedDeltas.push(reserve);
        if (cost + reserve <= 500) {
          cost += reserve;
          return [{ costMinor: cost }];
        }
        return [];
      },
      $executeRaw: async (_strings: TemplateStringsArray, ...vals: unknown[]) => {
        const release = Number(vals[0] ?? 0);
        released.push(release);
        cost = Math.max(0, cost - release);
        return 1;
      },
      assistantCostDimDaily: { update: async () => ({}) },
      assistantSession: { update: async () => ({}) },
    };
    const usage = { find: async () => ({ costMinor: 0, breakerTripped: false }), add: async () => ({ costMinor: 40, breakerTripped: false }), setBreaker: async () => undefined };
    const svc = new AssistantCostService(prisma as never, { record: async () => undefined } as never, {} as never, undefined, ref(usage));
    await svc.record({
      market: 'EG',
      sessionId: 's1',
      tokens: 10,
      costMinor: 40,
      newConversation: false,
      policy: {
        budgets: {
          costPerMarketDayMinor: 0,
          costPerTenantDayMinor: 500,
          costPerFeatureDayMinor: 0,
          costPerAgentDayMinor: 0,
        },
      } as never,
      tenantKey: 'sub:settle',
      reservations: [{ dim: 'TENANT', dimKey: 'sub:settle', reservedMinor: 100, cap: 500 }],
    });
    expect(cost).toBe(40);
    expect(released).toContain(60);
    expect(reservedDeltas).toEqual([]);
  });

  it('records the actual cost even when it overruns the cap, and trips the breaker (V4.3 section 93)', async () => {
    const row = { costMinor: 100, breakerTripped: false };
    const prisma = {
      $queryRaw: async () => [], // the increment past the cap is refused
      $executeRaw: async () => 1,
      assistantCostDimDaily: {
        update: async ({ data }: { data: { costMinor?: { increment: number }; breakerTripped?: boolean } }) => {
          row.costMinor += data.costMinor?.increment ?? 0;
          row.breakerTripped ||= !!data.breakerTripped;
          return row;
        },
      },
      assistantSession: { update: async () => ({}) },
    };
    const usage = { find: async () => null, add: async () => ({ costMinor: 900, breakerTripped: false }), setBreaker: async () => undefined };
    const svc = new AssistantCostService(prisma as never, { record: async () => undefined } as never, {} as never, undefined, ref(usage));
    await svc.record({
      market: 'EG', sessionId: 's1', tokens: 10, costMinor: 900, newConversation: false,
      policy: { budgets: { costPerMarketDayMinor: 0, costPerTenantDayMinor: 500, costPerFeatureDayMinor: 0, costPerAgentDayMinor: 0 } } as never,
      tenantKey: 'sub:over', reservations: [{ dim: 'TENANT', dimKey: 'sub:over', reservedMinor: 100, cap: 500 }],
    });
    expect(row).toEqual({ costMinor: 900, breakerTripped: true });
  });

  it('compensates earlier dim holds when a later reserve fails', async () => {
    const balance: Record<string, number> = { TENANT: 0, FEATURE: 0 };
    const prisma = {
      $queryRaw: async (_s: TemplateStringsArray, ...vals: unknown[]) => {
        const dim = String(vals[2] ?? '');
        const reserve = Number(vals[5] ?? 100);
        const cap = dim === 'TENANT' ? 200 : 50;
        if ((balance[dim] ?? 0) + reserve <= cap) {
          balance[dim] = (balance[dim] ?? 0) + reserve;
          return [{ costMinor: balance[dim]! }];
        }
        return [];
      },
      $executeRaw: async (_s: TemplateStringsArray, ...vals: unknown[]) => {
        const release = Number(vals[0] ?? 0);
        const dim = String(vals[3] ?? '');
        balance[dim] = Math.max(0, (balance[dim] ?? 0) - release);
        return 1;
      },
      assistantCostDimDaily: {
        findUnique: async () => null,
        update: async () => ({}),
      },
      assistantTurn: { aggregate: async () => ({ _sum: { tokensIn: 0, tokensOut: 0 } }) },
    };
    const svc = new AssistantCostService(prisma as never, { record: async () => undefined } as never, {} as never, undefined, ref({ find: async () => null }));
    const floor = Math.max(1, Number(process.env.ASSISTANT_DIM_RESERVE_FLOOR_MINOR ?? 100) || 100);
    // FEATURE cap 50 < floor 100 → FEATURE reserve fails after TENANT succeeds → TENANT released
    const verdict = await svc.check({
      market: 'EG',
      sub: null,
      session: { turns: 0, tokenBudgetUsed: 0 },
      policy: {
        budgets: {
          costPerMarketDayMinor: 0,
          costPerTenantDayMinor: 200,
          costPerFeatureDayMinor: 50,
          costPerAgentDayMinor: 0,
          turnsPerConversation: 20,
          tokensPerConversation: 100_000,
          tokensPerSubjectDay: 100_000,
        },
      } as never,
      tenantKey: 'sub:comp',
      featureKey: 'assistant.whatsapp',
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe('FEATURE_COST');
    expect(balance.TENANT).toBe(0);
    expect(balance.FEATURE).toBe(0);
    expect(floor).toBeGreaterThan(50);
  });
});

describe('AssistantUsageDaily owner port (CP-16a)', () => {
  const svcWith = (prisma: object, moduleRef?: never) => new AssistantCostService(prisma as never, { record: async () => undefined } as never, {} as never, undefined, moduleRef);

  it('breakerTripped and reset go through the owner port and never touch a Prisma delegate', async () => {
    const calls: unknown[][] = [];
    const usage = {
      find: async (...a: unknown[]) => { calls.push(['find', ...a]); return { breakerTripped: true }; },
      setBreaker: async (...a: unknown[]) => { calls.push(['setBreaker', ...a]); },
    };
    const svc = svcWith(new Proxy({}, { get: () => { throw new Error('a Prisma delegate was touched'); } }), ref(usage));
    const now = new Date('2026-12-27T10:00:00Z');
    expect(await svc.breakerTripped('EG', now)).toBe(true);
    await svc.reset('EG', 'actor-1', now);
    expect(calls[0]).toEqual(['find', svc.dayKey(now), 'EG']);
    expect(calls[1]).toEqual(['setBreaker', svc.dayKey(now), 'EG', false]);
  });

  it('fails closed with a typed error when no owner is registered (never a delegate fallback)', async () => {
    const emptyRef = { get: () => undefined } as never; // a container that has no owner registered
    await expect(svcWith({}, emptyRef).breakerTripped('EG')).rejects.toMatchObject({ status: 503 });
    await expect(svcWith({}, emptyRef).breakerTripped('EG')).rejects.toThrow('ASSISTANT_USAGE_STORE_UNAVAILABLE');
    await expect(svcWith({}).breakerTripped('EG')).rejects.toThrow('ASSISTANT_USAGE_STORE_UNAVAILABLE');
  });
});
