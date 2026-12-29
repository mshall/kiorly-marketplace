/**
 * Q-032 route S3': the assistant is a MARKETPLACE module and AiUsage stays PLATFORM with ai-gateway, so the one usage row of a billed
 * assistant turn is written through `AiGatewayService.recordUsage`, never through the Prisma delegate. Same fields, same place in the
 * persist sequence, same root client (no caller transaction), and a failed write is still ignored. Synthetic ids only.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, jest } from '@jest/globals';
import { AiGatewayService } from '../ai-gateway/ai-gateway-public';
import { AssistantOrchestrator } from './assistant.orchestrator';
import { emptyContext, type SessionContext } from './assistant.types';

const PHONE = '+201000000003';
const SUB = 'sub-q032-usage';

function harness(o: { mode: 'real' | 'mock'; sub: string | null; tokensIn?: number; tokensOut?: number; recordUsage?: () => Promise<void> }) {
  const calls: string[] = [];
  const session = { id: 's-usage', state: 'GREETING', turns: 0, language: 'en' };
  let ctx: SessionContext = emptyContext();
  const prisma = {
    assistantSession: { update: jest.fn(async () => ({ ...session })) },
    aiUsage: { create: jest.fn(async () => { calls.push('prisma.aiUsage.create'); return {}; }) },
    $transaction: jest.fn(async () => { throw new Error('no transaction expected'); }),
  };
  const sessions = {
    load: jest.fn(async () => ({ session: { ...session }, ctx: structuredClone(ctx), created: false, expiredPrevious: null })),
    save: jest.fn(async (_id: string, patch: { state?: string; ctx?: SessionContext; turnsIncrement?: boolean; language?: string }) => {
      if (patch.ctx) ctx = structuredClone(patch.ctx);
      if (patch.turnsIncrement) session.turns += 1;
      return { ...session };
    }),
    addTurn: jest.fn(async (t: { direction: string }) => { calls.push(`addTurn:${t.direction}`); return { id: 't1' }; }),
  };
  const cost = {
    record: jest.fn(async () => { calls.push('cost.record'); }),
    releaseReservations: jest.fn(async () => undefined),
  };
  const models = {
    get: jest.fn(async () => ({
      mode: o.mode, name: 'stub-model',
      step: async () => ({ kind: 'reply_intent', intent: 'offer_help' }),
      lastUsage: () => ({ tokensIn: o.tokensIn ?? 10, tokensOut: o.tokensOut ?? 5, costMinor: 2 }),
    })),
  };
  const ai = { recordUsage: jest.fn<(row: unknown) => Promise<void>>(o.recordUsage ?? (async () => { calls.push('ai.recordUsage'); })) };
  const direct = { isRemote: jest.fn(() => false), send: jest.fn(async () => { calls.push('send'); return { ok: true }; }) };
  const orch = new AssistantOrchestrator(
    prisma as never,
    { adapter: () => ({ mode: 'real' }) } as never,
    sessions as never,
    {} as never,
    { revokeAllPending: jest.fn(async () => undefined), revokeFor: jest.fn(async () => undefined) } as never,
    { isOpen: jest.fn(async () => false) } as never,
    cost as never,
    { record: jest.fn(async () => undefined) } as never,
    { get: jest.fn(async () => ({ retentionDays: 30, budgets: { tokensPerTurn: 1000 } })) } as never,
    models as never,
    { release: jest.fn(async () => undefined) } as never,
    { track: jest.fn(async () => undefined) } as never,
    direct as never,
    ai as never,
  );
  const input = {
    inbound: { text: 'hello there', providerRef: `pref-${o.mode}-${o.sub ?? 'anon'}`, phone: PHONE },
    conversation: { id: 'conv-usage', phone: PHONE, locale: 'en' },
    profile: o.sub ? { sub: o.sub, market: 'EG' } : null,
    now: new Date('2026-12-28T00:00:00.000Z'),
  };
  return { orch, input, prisma, ai, calls };
}

describe('Q-032 assistant AiUsage write goes through AiGatewayService', () => {
  it('a billed real-model turn records one usage row through the service, with the same fields, between the cost record and the OUT turn', async () => {
    const h = harness({ mode: 'real', sub: SUB });
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    expect(h.ai.recordUsage).toHaveBeenCalledTimes(1);
    expect(h.ai.recordUsage).toHaveBeenCalledWith({ sub: SUB, purpose: 'whatsapp_assistant', provider: 'assistant-real', promptVersion: 'assistant-v1', redactions: 0, source: 'AI' });
    expect(h.prisma.aiUsage.create).not.toHaveBeenCalled();
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.calls.filter((c) => c !== 'addTurn:IN')).toEqual(['cost.record', 'ai.recordUsage', 'addTurn:OUT', 'send']);
  });

  it('a mock-model turn records the mock provider and the RULES source', async () => {
    const h = harness({ mode: 'mock', sub: SUB });
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    expect(h.ai.recordUsage).toHaveBeenCalledWith({ sub: SUB, purpose: 'whatsapp_assistant', provider: 'assistant-mock', promptVersion: 'assistant-v1', redactions: 0, source: 'RULES' });
    expect(h.prisma.aiUsage.create).not.toHaveBeenCalled();
  });

  it('a failed usage write is ignored: the turn is still handled, the OUT turn is stored and the reply is sent', async () => {
    const h = harness({ mode: 'real', sub: SUB, recordUsage: async () => { throw new Error('usage store down'); } });
    await expect(h.orch.turn(h.input)).resolves.toBe('HANDLED');
    expect(h.ai.recordUsage).toHaveBeenCalledTimes(1);
    expect(h.calls).toContain('addTurn:OUT');
    expect(h.calls).toContain('send');
  });

  it('no row without a subject, and no row for a turn without tokens', async () => {
    const anon = harness({ mode: 'real', sub: null });
    await expect(anon.orch.turn(anon.input)).resolves.toBe('HANDLED');
    const free = harness({ mode: 'real', sub: SUB, tokensIn: 0, tokensOut: 0 });
    await expect(free.orch.turn(free.input)).resolves.toBe('HANDLED');
    for (const h of [anon, free]) {
      expect(h.ai.recordUsage).not.toHaveBeenCalled();
      expect(h.prisma.aiUsage.create).not.toHaveBeenCalled();
    }
  });

  it('AiGatewayService.recordUsage writes exactly those fields on the root client, outside any transaction, and rejects when the insert fails', async () => {
    const create = jest.fn(async (_args: unknown) => ({}));
    const $transaction = jest.fn();
    const svc = new AiGatewayService({ aiUsage: { create }, $transaction } as never, {} as never, {} as never);
    const row = { sub: SUB, purpose: 'whatsapp_assistant', provider: 'assistant-real', promptVersion: 'assistant-v1', redactions: 0, source: 'AI' as const };
    await expect(svc.recordUsage({ ...row, extra: 'dropped' } as never)).resolves.toBeUndefined();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ data: row });
    expect($transaction).not.toHaveBeenCalled();
    create.mockImplementationOnce(async () => { throw new Error('insert failed'); });
    await expect(svc.recordUsage(row)).rejects.toThrow('insert failed');
  });

  it('no non-spec file of the assistant module uses the AiUsage delegate (AiUsage stays with ai-gateway)', () => {
    const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : f.endsWith('.ts') && !f.endsWith('.spec.ts') ? [join(d, f)] : []));
    const all = files(__dirname);
    expect(all.length).toBeGreaterThan(20);
    expect(all.filter((f) => /\.aiUsage\b|\[['"]aiUsage['"]\]/.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});
