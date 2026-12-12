import { validateEvent } from '@kiorly/contracts';
import type { TestCtx } from './harness';

/** G-P1-02: the INTERNAL contract events written at a decision point. Every row validates against its contract and carries no person data. */
export async function internalEvents(c: TestCtx, type: string) {
  const rows = await c.prisma.outboxEvent.findMany({ where: { type }, orderBy: { createdAt: 'asc' } });
  for (const r of rows) {
    expect(r.target).toBe('INTERNAL');
    const v = validateEvent(type, { eventId: r.id, type, aggregateType: r.aggregateType, aggregateId: r.aggregateId, occurredAt: r.createdAt.toISOString(), data: r.payload });
    expect(v).toMatchObject({ valid: true });
    expect(JSON.stringify(r.payload)).not.toMatch(/\+20\d{6,}|phone|email|nationalId|sub_|note/i);
  }
  return rows.map((r) => r.payload as Record<string, any>);
}
