import { validateEvent } from '@kiorly/contracts';
import type { TestCtx } from './harness';

const FORBIDDEN_KEY = /phone|email|nationalId|note/i;
const FORBIDDEN_VALUE = /\+20\d{6,}|sub_/;
/** Checks field names and string values separately, so a random id that happens to contain a word (for example a cuid with "note" in it) cannot fail the test. */
function assertNoPersonData(v: unknown, path = 'payload'): void {
  if (typeof v === 'string') { expect([path, FORBIDDEN_VALUE.test(v)]).toEqual([path, false]); return; }
  if (Array.isArray(v)) { v.forEach((x, i) => assertNoPersonData(x, `${path}[${i}]`)); return; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { expect([`${path}.${k}`, FORBIDDEN_KEY.test(k)]).toEqual([`${path}.${k}`, false]); assertNoPersonData(x, `${path}.${k}`); }
}

/** G-P1-02: the INTERNAL contract events written at a decision point. Every row validates against its contract and carries no person data. */
export async function internalEvents(c: TestCtx, type: string) {
  const rows = await c.prisma.outboxEvent.findMany({ where: { type }, orderBy: { createdAt: 'asc' } });
  for (const r of rows) {
    expect(r.target).toBe('INTERNAL');
    const v = validateEvent(type, { eventId: r.id, type, aggregateType: r.aggregateType, aggregateId: r.aggregateId, occurredAt: r.createdAt.toISOString(), data: r.payload });
    expect(v).toMatchObject({ valid: true });
    assertNoPersonData(r.payload);
  }
  return rows.map((r) => r.payload as Record<string, any>);
}
