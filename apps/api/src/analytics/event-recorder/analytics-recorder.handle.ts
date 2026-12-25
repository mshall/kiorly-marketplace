import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@kiorly/prisma-client';
import { conflict } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import type { AnalyticsRecordAnswer, AnalyticsRecordInput, AnalyticsRecorderPort } from '@kiorly/platform/common/ports/analytics-recorder.port';
import { parseAnalyticsEvent, storedTimestamp } from './analytics-event-parse';

/** Kill switch (platform flag catalogue, default ON): OFF acknowledges the event and stores nothing. Evaluated per market. */
export const ANALYTICS_EVENT_DELIVERY_FLAG = 'kiorly.analytics_event_delivery';

/**
 * The MARKETPLACE side of SVC.analyticsRecorder (contract `analytics.event.v1`, write half; W418). The provider outbox relay delivers each `analytics.event.recorded.v1` row here over the signed
 * port. Idempotent by `eventKey` (stored as its SHA-256 digest behind a unique index): the same key arriving twice, concurrently or out of order stores one row. A key already bound to ANOTHER
 * market is a tenant mismatch and is refused (409), never re-bound. The kill switch OFF acknowledges without storing. Anything outside the closed classified set is a typed 400. Counts stay
 * commutative, so arrival order never changes the aggregate; the stored `createdAt` is the claimed time (clamped) so a late event lands in its own window.
 */
@Injectable()
export class AnalyticsRecorderHandle implements AnalyticsRecorderPort {
  private readonly log = new Logger('AnalyticsRecorder');
  constructor(private readonly prisma: PrismaService, @Optional() private readonly flags?: FlagsService) {}

  async record(input: AnalyticsRecordInput): Promise<AnalyticsRecordAnswer> {
    const ev = parseAnalyticsEvent(input);
    if (this.flags && !(await this.flags.isEnabled(ANALYTICS_EVENT_DELIVERY_FLAG, { market: ev.market }))) return { outcome: 'DISABLED' };
    try {
      await this.prisma.analyticsEvent.create({
        data: { name: ev.action, eventKey: ev.eventKeyDigest, market: ev.market, specialtyCode: ev.specialtyCode, providerId: ev.providerId, code: ev.code, district: ev.district, careType: ev.careType, serviceLocation: ev.serviceLocation, createdAt: storedTimestamp(ev.occurredAt) },
      });
      return { outcome: 'RECORDED' };
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') throw err; // anything else (database down) propagates: the signed port answers a typed 503 and the provider retries
      const existing = await this.prisma.analyticsEvent.findUnique({ where: { eventKey: ev.eventKeyDigest }, select: { market: true, name: true } });
      if (existing && (existing.market !== ev.market || existing.name !== ev.action)) {
        this.log.warn('analytics event key already bound to another market or action: refused');
        throw conflict('ANALYTICS_EVENT_TENANT_MISMATCH', 'The event key is already recorded for another market or action');
      }
      return { outcome: 'DUPLICATE' };
    }
  }
}
