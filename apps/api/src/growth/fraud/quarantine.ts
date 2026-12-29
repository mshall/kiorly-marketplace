import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/** The audit action written by `FraudHoldService.quarantineTouch` (fraud action QUARANTINE_TOUCH). A quarantined touch is not counted by any report; the touch row and every attribution decision stay untouched. */
export const TOUCH_QUARANTINE_ACTION = 'growth.fraud.touch_quarantine';
/** `GrowthTouchQuarantine.source` of a marker written by the fraud engine (the P12-26 backfill writes BACKFILL_AUDIT). */
export const TOUCH_QUARANTINE_SOURCE = 'FRAUD_ENGINE';

/**
 * Touch ids quarantined by the fraud engine (reports only), read from the Marketplace-owned `GrowthTouchQuarantine` (P12-26), never from the audit table: an empty or
 * unreachable audit owner cannot put a quarantined touch back into a report. Bounded: the most recent 100 000 markers of the last 400 days.
 */
export async function quarantinedTouchIds(db: Pick<PrismaService, 'growthTouchQuarantine'>, now = new Date()): Promise<string[]> {
  const rows = await db.growthTouchQuarantine.findMany({ where: { quarantinedAt: { gte: new Date(now.getTime() - 400 * 86_400_000) } }, select: { touchId: true }, orderBy: { quarantinedAt: 'desc' }, take: 100_000 });
  return [...new Set(rows.map((r) => r.touchId))];
}
