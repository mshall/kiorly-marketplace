import { Injectable, Logger } from '@nestjs/common';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';

/**
 * Vertical visits (Dental, Radiology, Nurse, Physio) for the healthcare calendar. W517, D09 wave 6 step P1 of the vertical booking ownership move
 * (workspace `_docs/service-separation/VERTICAL_BOOKING_MOVE_PLAN_2026-12-25.md`): the vertical booking table belongs to the PROVIDER zone, so the marketplace has NO
 * direct access to the table. The calendar asks the owner through the signed `ZoneReads` port and nothing else; this class is the only marketplace file that
 * names the model, and only in that form (shrink-only register: `vertical-booking-boundary-register.unit.spec.ts`).
 *
 * Honest answers (display read, so it fails soft but never lies):
 *  - OK            the owner answered; the rows are exactly the account's own HELD and CONFIRMED visits in the window.
 *  - UNAVAILABLE   the owner is not reachable, not part of this deployment, timed out, or answered something that is not a list: no rows and the calendar says it is incomplete.
 *  - DISABLED      the kill switch is OFF: the owner is not called; the calendar says it is incomplete.
 * There is deliberately NO fallback to a local table read: it would show a copy that stops being current once the provider is the writer.
 */
export const CARE_HUB_VERTICAL_READ_FLAG = 'kiorly.care_hub_vertical_read_owner';
const MARKET = 'EG';
const LIMIT = 500;

export type CareVisitsStatus = 'OK' | 'UNAVAILABLE' | 'DISABLED';
export interface CareVisitRow { id: string; sub: string; dependantId: string | null; startsAt: Date; status: string; serviceName: string; providerName: string }
export interface CareVisitsResult { status: CareVisitsStatus; rows: CareVisitRow[] }

/** The owner's reader for the one operation the calendar issues. The Marketplace has no local model for these rows since P5, so the type cannot come from the local Prisma client. */
interface OwnerVisitReader { findMany(args: { where: { sub: string; startsAt: { gte: Date; lt: Date }; status: { in: string[] } }; orderBy: { startsAt: 'asc' }; take: number; select: typeof SELECT }): Promise<unknown> }
const SELECT = { id: true, sub: true, dependantId: true, startsAt: true, status: true, serviceName: true, providerName: true } as const;

function decode(raw: unknown, sub: string): CareVisitRow[] | null {
  if (!Array.isArray(raw)) return null;
  const out: CareVisitRow[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    if (!r || typeof r !== 'object') return null;
    const startsAt = r.startsAt instanceof Date ? r.startsAt : new Date(String(r.startsAt));
    if (typeof r.id !== 'string' || typeof r.sub !== 'string' || typeof r.status !== 'string' || Number.isNaN(startsAt.getTime())) return null;
    if (r.sub !== sub) continue; // defence in depth: another account's row is never shown, whatever the owner answered
    out.push({ id: r.id, sub: r.sub, dependantId: typeof r.dependantId === 'string' ? r.dependantId : null, startsAt, status: r.status, serviceName: String(r.serviceName ?? ''), providerName: String(r.providerName ?? '') });
  }
  return out;
}

@Injectable()
export class CareVisitReader {
  private readonly log = new Logger(CareVisitReader.name);
  constructor(private readonly flags: FlagsService, private readonly zoneReads: ZoneReads) {}

  async read(sub: string, range: { gte: Date; lt: Date }): Promise<CareVisitsResult> {
    if (!(await this.flags.isEnabled(CARE_HUB_VERTICAL_READ_FLAG, { market: MARKET }))) return { status: 'DISABLED', rows: [] };
    try {
      const raw = await (this.zoneReads.of('VerticalBooking') as unknown as OwnerVisitReader).findMany({ where: { sub, startsAt: range, status: { in: ['HELD', 'CONFIRMED'] } }, orderBy: { startsAt: 'asc' }, take: LIMIT, select: SELECT });
      const rows = decode(raw, sub);
      if (rows) return { status: 'OK', rows };
      this.log.warn('care visits: the owner answered something that is not a list of visits');
    } catch (e) {
      const code = (e as { getResponse?: () => { code?: string } })?.getResponse?.()?.code ?? (e as Error)?.name ?? 'ERROR';
      this.log.warn(`care visits: the owner read is unavailable (${code})`); // no account id, no row data in the log
    }
    return { status: 'UNAVAILABLE', rows: [] };
  }
}
