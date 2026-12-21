import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, forbidden } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  attribution, buildFixture, COST_KINDS, DIMENSIONS, FIXTURE_COUNTS, FIXTURE_OVERLAP, fixtureTotals, funnel, multiProductUse, PRODUCTS, retention, STAGES, TOUCHES, unitCosts,
  type AcqEvent, type AcqView, type CostLine, type Dimension,
} from './acquisition-core';
import { g7SimulationAllowed } from './passport-v2-g7-flags';
import { auditG7, pseudo } from './passport-v2-g7-support';

const REF = /^[A-Za-z0-9_.:-]{1,80}$/;
const CHANNELS = ['SMS', 'EMAIL', 'WHATSAPP', 'RECEPTION_QR', 'PORTAL_LINK', 'PATIENT_SEARCH', 'WEB', 'MOBILE', 'API', 'REFERRAL'];

@Injectable()
export class PassportV2AcquisitionService {
  constructor(private readonly prisma: PrismaService) {}

  private window(q: { from?: string; to?: string }) {
    const to = q.to ? new Date(q.to) : new Date(); const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000);
    if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from >= to) throw badRequest('PERIOD_INVALID', 'from must be before to');
    return { from, to };
  }
  private view(v?: string): AcqView { if (v !== undefined && v !== 'COMMERCIAL' && v !== 'TEST_SYNTHETIC') throw badRequest('VIEW_INVALID', 'view must be COMMERCIAL or TEST_SYNTHETIC'); return (v as AcqView) ?? 'COMMERCIAL'; }
  private async events(to: Date): Promise<AcqEvent[]> {
    const rows = await this.prisma.passportV2AcquisitionEvent.findMany({ where: { occurredAt: { lt: to } }, take: 500000 });
    return rows.map((r) => ({ eventKey: r.eventKey, stage: r.stage as never, product: r.product, facility: r.facility, branch: r.branch, channel: r.channel, cohort: r.cohort, personKey: r.personKey, recordKey: r.recordKey, touch: r.touch as never, occurredAt: r.occurredAt, synthetic: r.synthetic, staff: r.staff }));
  }

  /** Producers send raw local references once; only pseudonyms are stored. A person mapping is accepted only when the producer asserts a permitted verified link. */
  async ingest(u: AuthUser, events: Record<string, unknown>[]) {
    if (!Array.isArray(events) || events.length < 1 || events.length > 500) throw badRequest('BATCH_SIZE', 'Send between 1 and 500 events');
    const out: { eventKey: string; outcome: 'STORED' | 'REPLAYED' | 'REJECTED'; code?: string }[] = [];
    for (const e of events) {
      const eventKey = String(e.eventKey ?? '');
      const bad = (code: string) => out.push({ eventKey, outcome: 'REJECTED', code });
      if (!REF.test(eventKey)) { bad('EVENT_KEY_INVALID'); continue; }
      if (!(STAGES as readonly string[]).includes(String(e.stage))) { bad('STAGE_INVALID'); continue; }
      if (!(PRODUCTS as readonly string[]).includes(String(e.product))) { bad('PRODUCT_INVALID'); continue; }
      if (!CHANNELS.includes(String(e.channel))) { bad('CHANNEL_INVALID'); continue; }
      if (e.touch != null && !(TOUCHES as readonly string[]).includes(String(e.touch))) { bad('TOUCH_INVALID'); continue; }
      if (!REF.test(String(e.facility ?? '')) || !REF.test(String(e.branch ?? '')) || !REF.test(String(e.recordRef ?? ''))) { bad('REFERENCE_INVALID'); continue; }
      const at = new Date(String(e.occurredAt)); if (Number.isNaN(at.getTime())) { bad('TIME_INVALID'); continue; }
      const mapped = e.verifiedMapping === true && typeof e.personRef === 'string' && REF.test(e.personRef);
      if ((e.personRef != null) && !mapped) { bad('UNVERIFIED_MAPPING'); continue; }
      const data = { eventKey, stage: String(e.stage), product: String(e.product), facility: String(e.facility), branch: String(e.branch), channel: String(e.channel), cohort: e.cohort === 'HOLDOUT' ? 'HOLDOUT' : 'TREATED', personKey: mapped ? pseudo('PERSON', String(e.personRef)) : null, recordKey: pseudo(`REC:${e.product}`, String(e.recordRef)), touch: e.touch == null ? null : String(e.touch), synthetic: e.synthetic !== false, staff: e.staff === true, occurredAt: at };
      try { await this.prisma.passportV2AcquisitionEvent.create({ data }); out.push({ eventKey, outcome: 'STORED' }); }
      catch (err) { if ((err as { code?: string }).code === 'P2002') out.push({ eventKey, outcome: 'REPLAYED' }); else throw err; }
    }
    await auditG7(this.prisma, u.sub, 'acquisition.ingest', 'acquisition', null, { count: events.length, stored: out.filter((o) => o.outcome === 'STORED').length });
    return { results: out };
  }
  async addCost(u: AuthUser, b: Record<string, unknown>) {
    if (!(COST_KINDS as readonly string[]).includes(String(b.kind))) throw badRequest('KIND_INVALID', `kind must be one of ${COST_KINDS.join(', ')}`);
    if (!Number.isInteger(b.amountMinor) || (b.amountMinor as number) < 0) throw badRequest('AMOUNT_INVALID', 'amountMinor must be a non-negative integer');
    if (!(PRODUCTS as readonly string[]).includes(String(b.product)) || !CHANNELS.includes(String(b.channel))) throw badRequest('DIMENSION_INVALID', 'product or channel invalid');
    const r = await this.prisma.passportV2AcquisitionCost.create({ data: { kind: String(b.kind), amountMinor: b.amountMinor as number, product: String(b.product), channel: String(b.channel), synthetic: b.synthetic !== false, occurredAt: b.occurredAt ? new Date(String(b.occurredAt)) : new Date(), createdBy: u.sub } });
    await auditG7(this.prisma, u.sub, 'acquisition.cost', 'acquisition-cost', r.id, { kind: r.kind, synthetic: r.synthetic });
    return { id: r.id };
  }

  async funnel(q: { from?: string; to?: string; view?: string; groupBy?: string }) {
    const w = this.window(q); const dims = (q.groupBy ?? 'product').split(',').map((s) => s.trim()).filter(Boolean);
    if (dims.length > 3 || dims.some((d) => !(DIMENSIONS as readonly string[]).includes(d))) throw badRequest('GROUP_INVALID', `groupBy takes up to 3 of ${DIMENSIONS.join(', ')}`);
    const f = funnel(await this.events(w.to), w, this.view(q.view), dims as Dimension[]);
    return { ...f, window: { from: w.from, to: w.to }, windows: 'Counts use event time inside the window; people are distinct identities; the SUM of per-product counts is shown as channelSums and is not unique growth.', lag: 'First marketplace bookings lag activation; recent cohorts are right-censored.' };
  }
  async attribution(q: { from?: string; to?: string; view?: string; lagDays?: string }) {
    const w = this.window(q); const lag = q.lagDays ? Number(q.lagDays) : 30; if (!Number.isInteger(lag) || lag < 1 || lag > 180) throw badRequest('LAG_INVALID', 'lagDays must be 1 to 180');
    return attribution(await this.events(w.to), w, this.view(q.view), lag);
  }
  async costs(q: { from?: string; to?: string; view?: string; product?: string }) {
    const w = this.window(q); if (q.product && !(PRODUCTS as readonly string[]).includes(q.product)) throw badRequest('PRODUCT_INVALID', 'Unknown product');
    const lines = (await this.prisma.passportV2AcquisitionCost.findMany({ where: { occurredAt: { gte: w.from, lt: w.to } } })).map((c): CostLine => ({ kind: c.kind, amountMinor: c.amountMinor, product: c.product, channel: c.channel, synthetic: c.synthetic, occurredAt: c.occurredAt }));
    return unitCosts(await this.events(w.to), lines, w, this.view(q.view), q.product);
  }
  async usage(q: { from?: string; to?: string; view?: string; cohortMonth?: string }) {
    const w = this.window(q); const all = await this.events(w.to); const v = this.view(q.view);
    const cm = q.cohortMonth ? new Date(`${q.cohortMonth}-01T00:00:00Z`) : new Date(w.from);
    if (Number.isNaN(cm.getTime())) throw badRequest('MONTH_INVALID', 'cohortMonth must look like 2027-01');
    return { multiProduct: multiProductUse(all, w, v), retention: retention(all, cm, v) };
  }

  /** In-memory demonstration of the fixture and the overlap; touches no table, so it can never reach business reporting. */
  fixture(u: AuthUser) {
    if (!g7SimulationAllowed()) throw forbidden('SIMULATION_NOT_ALLOWED', 'The fixture runs only in local, dev or isolated test environments');
    const base = new Date('2027-01-05T09:00:00Z'); const w = { from: new Date('2027-01-01T00:00:00Z'), to: new Date('2027-02-01T00:00:00Z') };
    const f = funnel(buildFixture(base), w, 'TEST_SYNTHETIC', ['product']); const t = fixtureTotals();
    return {
      label: 'FIXTURE_SYNTHETIC_NOT_COMMERCIAL', counts: FIXTURE_COUNTS, overlapPlan: FIXTURE_OVERLAP, totals: t,
      byProduct: f.rows.map((r) => ({ product: r.key.product, eligible: r.uniqueEligibleRecipients, activated: r.activatedPeople, activationRate: r.rates.activation })),
      channelSumActivated: f.channelSums.activated, uniqueActivated: f.unique.activated, overlapRemoved: f.overlap.activated,
      explanation: 'The six product counts add to the channel sum. People who activated in more than one product (linked through verified mappings) are counted once in unique growth, so the sum overstates growth by the overlap.',
      commercialView: funnel(buildFixture(base), w, 'COMMERCIAL', ['product']).rows.length === 0 ? 'EMPTY: synthetic data is excluded from business reporting' : 'LEAK',
    };
  }
}
