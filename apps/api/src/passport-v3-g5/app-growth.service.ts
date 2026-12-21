import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { OPS_ROLES } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { payloadFingerprint, type View } from '../passport-scale/passport-scale-public';
import { passportScalePseudonym as psPseudonym } from '../passport-scale/passport-scale-public';
import {
  APP_EVENT_DICTIONARY, APP_GROWTH_DICTIONARY_VERSION, APP_ORIGIN_TYPES, computeAppGrowth, consentAllows, MIN_CELL, validateAppEvent,
  type AppGrowthCost, type StoredEvent,
} from './app-growth-core';
import { auditV3G5, pseudoV3 } from './passport-v3-g5-support';

/** Property keys that hold a reference to another subject; the server pseudonymises them with the matching kind so they join to subject refs without a raw id ever being stored. */
const REF_KIND: Record<string, string> = { personRef: 'PERSON', accountRef: 'ACCOUNT', installationRef: 'INSTALLATION', deviceRef: 'DEVICE', orgRef: 'ORG', visitorRef: 'WEB_VISITOR' };
export type AppIngestOutcome = { eventId: string; outcome: 'STORED' | 'REPLAYED' | 'DUPLICATE_SUBJECT' | 'DROPPED_NO_CONSENT' | 'DROPPED_OPT_OUT' | 'REJECTED' | 'CONFLICT'; code?: string; message?: string };
type Raw = Record<string, unknown>;
const isStaff = (u: AuthUser): boolean => u.roles.some((r) => OPS_ROLES.includes(r)) || (u.assignmentsFromClaim === true && (u.assignments ?? []).length > 0);

@Injectable()
export class PassportV3AppGrowthService {
  constructor(private readonly prisma: PrismaService) {}

  dictionary() {
    return {
      version: APP_GROWTH_DICTIONARY_VERSION, minCell: MIN_CELL, consentRule: 'Only events with consent GRANTED are stored. Direct care, records and bookings never depend on analytics or marketing consent.',
      appOriginTypes: APP_ORIGIN_TYPES,
      events: APP_EVENT_DICTIONARY.map((e) => ({ type: e.type, version: e.version, subjectKind: e.subjectKind, properties: Object.keys(e.props), dedupe: e.dedupe, description: e.description, origin: APP_ORIGIN_TYPES.includes(e.type) ? 'APP' : 'SERVER' })),
      never: ['diagnoses or clinical detail', 'document names', 'raw search text', 'private provider-patient links (only opaque pseudonyms)', 'exact location (market code only)', 'contact data, tokens or links'],
    };
  }

  /**
   * App path: a signed-in app reports events about its own signed-in actor. The server derives the account and person from the session, ignoring what the client says about them,
   * accepts only app-origin types, and derives the staff marker from the session roles.
   */
  async ingestFromApp(u: AuthUser, events: Raw[], now = new Date()) {
    this.batch(events);
    const prepared = events.map((raw) => {
      const type = String(raw?.type ?? '');
      if (!APP_ORIGIN_TYPES.includes(type)) return { raw, reject: { code: 'TYPE_NOT_ALLOWED_FROM_APP', message: `${type} is emitted by a server, not by the app` } };
      const subject = raw.subject as { kind?: string; id?: string } | undefined;
      const props = { ...((raw.props as Raw | undefined) ?? {}) };
      if (subject?.kind === 'ACCOUNT' || subject?.kind === 'PERSON') subject.id = u.sub; // never the client's claim about who it is
      if ('personRef' in props) props.personRef = u.sub; if ('accountRef' in props) props.accountRef = u.sub;
      return { raw: { ...raw, staff: isStaff(u), subject, props } as Raw };
    });
    return this.ingest(prepared, now);
  }

  /** Server path (super admin / service seat): web, booking, relationship and cohort facts from the systems that own them. */
  async ingestFromServer(u: AuthUser, events: Raw[], now = new Date()) {
    this.batch(events);
    const out = await this.ingest(events.map((raw) => ({ raw })), now);
    await auditV3G5(this.prisma, u.sub, 'app_growth.ingest', 'app-growth', null, { received: events.length, stored: out.stored });
    return out;
  }

  private batch(events: Raw[]) { if (!Array.isArray(events) || events.length < 1 || events.length > 200) throw badRequest('BATCH_SIZE', 'Send between 1 and 200 events'); }

  private async ingest(items: { raw: Raw; reject?: { code: string; message: string } }[], now: Date) {
    const results: AppIngestOutcome[] = []; let stored = 0;
    for (const { raw, reject } of items) {
      const eventId = String(raw?.eventId ?? '');
      if (reject) { results.push({ eventId, outcome: 'REJECTED', ...reject }); continue; }
      const v = validateAppEvent(raw, now);
      if (!v.ok) { results.push({ eventId, outcome: 'REJECTED', code: v.code, message: v.message }); continue; }
      const r = raw as unknown as { subject: { kind: string; id: string }; channel: string; market: string; synthetic: boolean; staff: boolean; consent: string };
      // Consent first: nothing about a person is kept without it.
      if (!consentAllows(r.consent)) { results.push({ eventId, outcome: 'DROPPED_NO_CONSENT' }); continue; }
      const subjectRef = pseudoV3(r.subject.kind, r.subject.id);
      // Opt-out is shared with the ps-07 measurement (one list, one erasure), so a person who left growth measurement stays out of both.
      const optRefs = [psPseudonym(r.subject.kind, r.subject.id)]; if (typeof v.props.personRef === 'string') optRefs.push(psPseudonym('PERSON', v.props.personRef));
      if (await this.prisma.passportGrowthOptOut.findFirst({ where: { subjectRef: { in: optRefs } } })) { results.push({ eventId, outcome: 'DROPPED_OPT_OUT' }); continue; }
      const props: Record<string, string | boolean> = {};
      for (const [k, val] of Object.entries(v.props)) props[k] = REF_KIND[k] && typeof val === 'string' ? pseudoV3(REF_KIND[k]!, val) : val;
      const fingerprint = payloadFingerprint({ type: v.def.type, version: v.def.version, subjectRef, occurredAt: v.occurredAt, props });
      const existing = await this.prisma.passportV3AppGrowthEvent.findUnique({ where: { id: eventId } });
      if (existing) { results.push(existing.fingerprint === fingerprint ? { eventId, outcome: 'REPLAYED' } : { eventId, outcome: 'CONFLICT', code: 'EVENT_ID_REUSED', message: 'The same eventId arrived with different content' }); continue; }
      try {
        await this.prisma.passportV3AppGrowthEvent.create({ data: { id: eventId, type: v.def.type, version: v.def.version, subjectKind: r.subject.kind, subjectRef, occurredAt: v.occurredAt, channel: r.channel, market: r.market.toUpperCase(), synthetic: r.synthetic, staff: r.staff, props: props as never, fingerprint, dedupeKey: v.def.dedupe === 'EVENT_ID' ? null : subjectRef } });
        stored += 1; results.push({ eventId, outcome: 'STORED' });
      } catch (e) {
        if ((e as { code?: string }).code === 'P2002') results.push({ eventId, outcome: 'DUPLICATE_SUBJECT' }); else throw e;
      }
    }
    return { results, stored };
  }

  /** The signed-in person leaves app growth measurement: recorded in the shared opt-out list and everything stored for them in this table is erased. */
  async optOutSelf(u: AuthUser) {
    const acc = pseudoV3('ACCOUNT', u.sub); const per = pseudoV3('PERSON', u.sub);
    for (const kind of ['ACCOUNT', 'PERSON']) { const ref = psPseudonym(kind, u.sub); await this.prisma.passportGrowthOptOut.upsert({ where: { subjectRef: ref }, create: { subjectRef: ref }, update: {} }); }
    let erased = (await this.prisma.passportV3AppGrowthEvent.deleteMany({ where: { subjectRef: { in: [acc, per] } } })).count;
    erased += await this.prisma.$executeRaw`DELETE FROM "PassportV3AppGrowthEvent" WHERE props->>'personRef' = ${per} OR props->>'accountRef' = ${acc}`;
    await auditV3G5(this.prisma, u.sub, 'app_growth.opt_out', 'app-growth', null, { erased });
    return { optedOut: true, eventsErased: erased };
  }

  private async stored(to: Date): Promise<StoredEvent[]> {
    // Read up to now, not to the window end: day-N retention and later cancellations need behaviour after the window.
    const rows = await this.prisma.passportV3AppGrowthEvent.findMany({ where: { occurredAt: { lt: new Date(Math.max(to.getTime(), Date.now())) } }, take: 500000 });
    return rows.map((r) => ({ type: r.type, subjectRef: r.subjectRef, occurredAt: r.occurredAt, channel: r.channel, synthetic: r.synthetic, staff: r.staff, props: r.props as Record<string, string | boolean>, market: r.market }));
  }
  private window(q: { from?: string; to?: string }) {
    const to = q.to ? new Date(q.to) : new Date(); const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000);
    if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from >= to) throw badRequest('PERIOD_INVALID', 'from must be before to');
    return { from, to };
  }

  /** The Control Center view "Patient App & Marketplace Growth". Ops roles only; COMMERCIAL excludes synthetic and staff traffic and suppresses small cells. */
  async view(q: { from?: string; to?: string; view?: string; market?: string }, now = new Date()) {
    if (q.view !== undefined && q.view !== 'COMMERCIAL' && q.view !== 'TEST_SYNTHETIC') throw badRequest('VIEW_INVALID', 'view must be COMMERCIAL or TEST_SYNTHETIC');
    const market = q.market ? q.market.toUpperCase() : undefined; if (market && !/^[A-Z]{2}$/.test(market)) throw badRequest('MARKET_INVALID', 'market must be a 2 letter code');
    const w = this.window(q); const view = (q.view as View | undefined) ?? 'COMMERCIAL';
    const events = (await this.stored(w.to)).filter((e) => !market || e.market === market);
    const costs: AppGrowthCost[] = (await this.prisma.passportGrowthCost.findMany({ where: { occurredAt: { gte: w.from, lt: w.to } } })).map((c) => ({ category: c.category, amountMinor: c.amountMinor, occurredAt: c.occurredAt, synthetic: c.synthetic }));
    return { ...computeAppGrowth(events, w, view, { now, costs }), market: market ?? 'ALL' };
  }
}
