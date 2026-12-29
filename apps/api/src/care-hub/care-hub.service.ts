import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { decryptField, encryptField } from '@kiorly/platform/common/crypto';
import { badRequest, forbidden, notFound, unavailable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { BOOKING_INTENT_READS, PROVIDER_OWNED_READS, type BookingIntentReads, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PayReadsHandle } from '@kiorly/platform/pay/pay-public';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { GuardianReads } from '../common/ports/guardian-reads';
import { CARE_HUB_FLAG, route } from './care-hub.core';
import { CareVisitReader } from './care-visits';

const MARKET = 'EG';
const D = 86_400_000;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const day = (s: string) => {
  const d = new Date(`${s}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw badRequest('DATE_INVALID', 'Use a real date, yyyy-mm-dd');
  return d;
};
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export interface ReminderInput { name: string; times: string[]; startsOn: string; endsOn?: string; dependantId?: string }

/**
 * Q-217 (DS-5f): ON = the calendar reads the PROVIDER-owned booking intents and lab bookings through the owner read ports (BOOKING_INTENT_READS, PROVIDER_OWNED_READS);
 * an unbound port is the typed 503, never a local fallback. Default OFF (any value but `true`): the legacy local read below stays in use until the switch is turned on.
 */
export const CARE_HUB_CALENDAR_OWNER_READS = 'SEPARATION_CARE_HUB_CALENDAR_OWNER_READS';
export const careHubCalendarOwnerReads = (env: Record<string, string | undefined> = process.env) => (env[CARE_HUB_CALENDAR_OWNER_READS] ?? '').trim().toLowerCase() === 'true';
interface CalendarOwnedReads { bookings: Pick<BookingIntentReads, 'findMany'>; labs: Pick<ProviderOwnedReads['labBooking'], 'findMany'> }

@Injectable()
export class CareHubService implements OnModuleInit {
  /** Pay is provider-owned (AH-C1 P1): payments are read through SVC.payReads. Bound = the signed port to the Pay owner; unbound (single database, Pay in this process) = the same handle implementation over this database. */
  private readonly payReads: Pick<PayReadsHandle, 'listBySubject'>;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly patients: PatientService, private readonly careVisits: CareVisitReader, private readonly guardians: GuardianReads, @Optional() @Inject(SVC.payReads) payReads?: Pick<PayReadsHandle, 'listBySubject'>,
    @Optional() @Inject(BOOKING_INTENT_READS) private readonly bookingReads?: BookingIntentReads, @Optional() @Inject(PROVIDER_OWNED_READS) private readonly providerOwned?: ProviderOwnedReads) {
    this.payReads = payReads ?? new PayReadsHandle(prisma);
  }

  private calendarOwnedReads(): CalendarOwnedReads {
    if (!careHubCalendarOwnerReads()) return this.legacyLocalCalendarReads();
    if (!this.bookingReads || !this.providerOwned) throw unavailable('OWNER_PORT_UNAVAILABLE', 'The provider booking source is not bound in this process; try again later', { port: this.bookingReads ? 'owner-read-provider' : 'owner-booking-intent-reads', reason: 'NOT_BOUND' });
    return { bookings: this.bookingReads, labs: this.providerOwned.labBooking };
  }

  // BEGIN legacy-local-calendar-reads: switch OFF only; deleted together with CARE_HUB_CALENDAR_OWNER_READS in the contract step.
  // Same call form as before Q-217, so the S12-R004 direct-reader register keeps listing this file while the local read exists.
  private legacyLocalCalendarReads(): CalendarOwnedReads {
    const p = this.prisma;
    return { bookings: { findMany: (args) => p.bookingIntent.findMany(args) }, labs: { findMany: (args) => p.labBooking.findMany(args) } };
  }
  // END legacy-local-calendar-reads

  onModuleInit() {
    this.patients.registerExport('medicationReminders', async (sub) => (await this.prisma.medicationReminder.findMany({ where: { sub } })).map((r) => this.reminder(r)));
    this.patients.registerAnonymizer('medicationReminders', async (sub) => { await this.prisma.medicationReminder.deleteMany({ where: { sub } }); });
  }

  private on() { return this.flags.assertEnabled(CARE_HUB_FLAG, { market: MARKET }); }

  private reminder(r: { id: string; dependantId: string | null; nameEnc: string; times: string[]; startsOn: Date; endsOn: Date | null; active: boolean }) {
    return { id: r.id, dependantId: r.dependantId, name: decryptField(r.nameEnc), times: r.times, startsOn: ymd(r.startsOn), endsOn: r.endsOn ? ymd(r.endsOn) : null, active: r.active };
  }

  async reminders(sub: string) {
    await this.on();
    return (await this.prisma.medicationReminder.findMany({ where: { sub, active: true }, orderBy: { createdAt: 'desc' } })).map((r) => this.reminder(r));
  }

  async addReminder(sub: string, i: ReminderInput) {
    await this.on();
    const times = [...new Set(i.times)].sort();
    if (!times.length || times.length > 6 || !times.every((t) => TIME.test(t))) throw badRequest('TIMES_INVALID', 'Give 1 to 6 times as HH:MM');
    if (!i.name.trim()) throw badRequest('NAME_REQUIRED', 'Name the medicine');
    const startsOn = day(i.startsOn);
    const endsOn = i.endsOn ? day(i.endsOn) : null;
    if (endsOn && endsOn < startsOn) throw badRequest('DATE_INVALID', 'The end date is before the start date');
    // AH-C2 P12-12b (care-hub:57): G1 guardianFacts with the exact codes/messages of assertGuardian (linked ignores expiry; expired is the age-of-majority refusal).
    // An unavailable owner throws the typed 503: no reminder is created (never allowed by default).
    if (i.dependantId) {
      const d = await this.guardians.guardianFacts(sub, i.dependantId);
      if (!d.linked) throw forbidden('NOT_GUARDIAN', 'Not a guardian of this dependant');
      if (d.expired) throw forbidden('GUARDIAN_ACCESS_EXPIRED', 'Dependant reached age of majority');
    }
    if ((await this.prisma.medicationReminder.count({ where: { sub, active: true } })) >= 30) throw forbidden('REMINDER_LIMIT', 'Stop an old reminder before adding another');
    return this.reminder(await this.prisma.medicationReminder.create({ data: { id: newId('kx_mr'), sub, dependantId: i.dependantId ?? null, nameEnc: encryptField(i.name.trim()), times, startsOn, endsOn } }));
  }

  async stopReminder(sub: string, id: string) {
    await this.on();
    const n = await this.prisma.medicationReminder.updateMany({ where: { id, sub, active: true }, data: { active: false } });
    if (!n.count) throw notFound('REMINDER_NOT_FOUND', 'No such reminder');
    return { ok: true };
  }

  /** The healthcare calendar: what Kiorly knows is scheduled, for this account, in a window of at most 62 days. */
  async calendar(sub: string, q: { from?: string; to?: string }) {
    await this.on();
    const from = q.from ? day(q.from) : day(ymd(new Date()));
    const to = q.to ? day(q.to) : new Date(from.getTime() + 14 * D);
    if (to < from || to.getTime() - from.getTime() > 62 * D) throw badRequest('RANGE_INVALID', 'Choose a range of up to 62 days');
    const end = new Date(to.getTime() + D);
    const range = { gte: from, lt: end };
    const p = this.prisma;
    const owned = this.calendarOwnedReads();
    // Vertical visits belong to the PROVIDER zone: read through the owner port (CareVisitReader), never from a local table. A missing owner is reported, not hidden.
    const [bookings, visits, labs, followUps, meds] = await Promise.all([
      owned.bookings.findMany({ where: { sub, startsAt: range, status: { in: ['HELD', 'PENDING_CLINIC', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED'] } } }),
      this.careVisits.read(sub, range),
      owned.labs.findMany({ where: { sub, slotStartsAt: range, status: { notIn: ['REJECTED', 'CANCELLED'] } } }),
      p.followUpReminder.findMany({ where: { sub, dueAt: range, status: { not: 'CANCELLED' } } }),
      p.medicationReminder.findMany({ where: { sub, active: true, startsOn: { lte: to }, OR: [{ endsOn: null }, { endsOn: { gte: from } }] } }),
    ]);
    const items: { kind: string; at: string; title: string | null; status: string | null; link: string; dependantId: string | null }[] = [
      ...bookings.map((b) => ({ kind: 'APPOINTMENT', at: b.startsAt.toISOString(), title: null, status: b.status, link: `/appointments/${b.id}`, dependantId: b.dependantId })),
      ...visits.rows.map((b) => ({ kind: 'CARE_VISIT', at: b.startsAt.toISOString(), title: `${b.serviceName} · ${b.providerName}`, status: b.status, link: '/care', dependantId: b.dependantId })),
      ...labs.map((b) => ({ kind: 'LAB_VISIT', at: b.slotStartsAt.toISOString(), title: null, status: b.status, link: `/lab/bookings/${b.id}`, dependantId: null })),
      ...followUps.map((f) => ({ kind: 'FOLLOW_UP', at: f.dueAt.toISOString(), title: null, status: f.status, link: f.recordId ? `/records/${f.recordId}` : '/records', dependantId: null })),
    ];
    // medicine times are market-local wall-clock times: sent without a zone so the screen shows exactly what the patient typed
    for (const m of meds.map((x) => this.reminder(x))) {
      for (let t = from.getTime(); t <= to.getTime(); t += D) {
        const d = ymd(new Date(t));
        if (d < m.startsOn || (m.endsOn && d > m.endsOn)) continue;
        for (const time of m.times) items.push({ kind: 'MEDICINE', at: `${d}T${time}:00`, title: m.name, status: null, link: '/my-care', dependantId: m.dependantId });
      }
    }
    // `incomplete` names the sources that could not be read (today only CARE_VISIT); an app shows "some visits may be missing" instead of an empty calendar
    return { from: ymd(from), to: ymd(to), items: items.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 500), incomplete: visits.status === 'OK' ? [] : ['CARE_VISIT'], sources: { careVisits: visits.status } };
  }

  /** Only money actually moved through Kiorly. Cash paid at a provider is unknown here and is not estimated. */
  async expenses(sub: string) {
    await this.on();
    const rows = (await this.payReads.listBySubject({ sub, statuses: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'], limit: 500 })).items;
    const totals: Record<string, { paidMinor: number; refundedMinor: number; netMinor: number; pendingRefundMinor: number }> = {};
    const items = rows.map((r) => {
      const t = (totals[r.currency] ??= { paidMinor: 0, refundedMinor: 0, netMinor: 0, pendingRefundMinor: 0 });
      const pending = r.refunds.filter((x) => x.status === 'REQUESTED').reduce((a, x) => a + x.amountMinor, 0);
      t.paidMinor += r.amountMinor; t.refundedMinor += r.refundedMinor; t.netMinor += r.amountMinor - r.refundedMinor; t.pendingRefundMinor += pending;
      return { id: r.id, purpose: r.purpose, currency: r.currency, amountMinor: r.amountMinor, refundedMinor: r.refundedMinor, pendingRefundMinor: pending, at: new Date(r.capturedAt ?? r.createdAt), refunds: r.refunds.map((x) => ({ amountMinor: x.amountMinor, status: x.status, at: new Date(x.settledAt ?? x.createdAt) })) };
    });
    return { coverage: 'KIORLY_PAYMENTS_ONLY', totals, items };
  }

  /** The text is classified and dropped: it is not stored or logged. */
  async navigate(text: string) {
    await this.on();
    const r = route(text);
    return { ...r, source: 'RULES', ai: false, ...(r.emergency ? { emergencyNumber: '123' } : {}) };
  }
}
