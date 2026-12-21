import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  COST_CATEGORIES, computeCosts, computeMetrics, DICTIONARY_VERSION, EVENT_DICTIONARY, evaluateHypotheses, payloadFingerprint, validateEvent,
  type CostLine, type StoredEvent, type View,
} from './growth-core';
import { auditPs, pseudonym } from './passport-scale-support';
import { BASELINE, runModel, validateParams, type ModelParams } from './sensitivity-core';

/** Property keys that hold a reference to another subject; the server pseudonymises them with the matching kind so they join to subject refs without ever storing a raw id. */
const REF_KIND: Record<string, string> = { personRef: 'PERSON', orgRef: 'ORG', recordRef: 'RECORD' };
export type IngestOutcome = { eventId: string; outcome: 'STORED' | 'REPLAYED' | 'DUPLICATE_SUBJECT' | 'DROPPED_OPT_OUT' | 'REJECTED' | 'CONFLICT'; code?: string; message?: string };

@Injectable()
export class PassportGrowthService {
  constructor(private readonly prisma: PrismaService) {}

  dictionary() { return { version: DICTIONARY_VERSION, events: EVENT_DICTIONARY.map((e) => ({ type: e.type, version: e.version, subjectKind: e.subjectKind, purposes: e.purposes, properties: Object.keys(e.props), dedupe: e.dedupe, description: e.description })) }; }

  async ingest(u: AuthUser, events: Record<string, unknown>[], now = new Date()): Promise<{ results: IngestOutcome[]; stored: number }> {
    if (!Array.isArray(events) || events.length < 1 || events.length > 200) throw badRequest('BATCH_SIZE', 'Send between 1 and 200 events');
    const results: IngestOutcome[] = []; let stored = 0;
    for (const raw of events) {
      const eventId = String((raw as { eventId?: unknown }).eventId ?? '');
      const v = validateEvent(raw, now);
      if (!v.ok) { results.push({ eventId, outcome: 'REJECTED', code: v.code, message: v.message }); continue; }
      const subject = (raw as { subject: { kind: string; id: string } }).subject;
      const subjectRef = pseudonym(subject.kind, subject.id);
      if (await this.prisma.passportGrowthOptOut.findUnique({ where: { subjectRef } })) { results.push({ eventId, outcome: 'DROPPED_OPT_OUT' }); continue; }
      const props: Record<string, string | boolean> = {};
      for (const [k, val] of Object.entries(v.props)) props[k] = REF_KIND[k] && typeof val === 'string' ? pseudonym(REF_KIND[k], val) : val;
      const personRef = typeof props.personRef === 'string' ? props.personRef : null;
      if (personRef && await this.prisma.passportGrowthOptOut.findUnique({ where: { subjectRef: personRef } })) { results.push({ eventId, outcome: 'DROPPED_OPT_OUT' }); continue; }
      const fingerprint = payloadFingerprint({ type: v.def.type, version: v.def.version, subjectRef, occurredAt: v.occurredAt, props });
      const existing = await this.prisma.passportGrowthEvent.findUnique({ where: { id: eventId } });
      if (existing) { results.push(existing.fingerprint === fingerprint ? { eventId, outcome: 'REPLAYED' } : { eventId, outcome: 'CONFLICT', code: 'EVENT_ID_REUSED', message: 'The same eventId arrived with different content' }); continue; }
      const r = raw as { channel: string; market: string; synthetic: boolean; staff: boolean; purpose: string };
      try {
        await this.prisma.passportGrowthEvent.create({ data: { id: eventId, type: v.def.type, version: v.def.version, purpose: r.purpose, subjectKind: subject.kind, subjectRef, occurredAt: v.occurredAt, channel: r.channel, market: r.market.toUpperCase(), synthetic: r.synthetic, staff: r.staff, props: props as never, fingerprint, dedupeKey: v.def.dedupe === 'EVENT_ID' ? null : subjectRef } });
        stored += 1; results.push({ eventId, outcome: 'STORED' });
      } catch (e) {
        if ((e as { code?: string }).code === 'P2002') results.push({ eventId, outcome: 'DUPLICATE_SUBJECT' }); else throw e;
      }
    }
    return { results, stored };
  }

  /** Opt-out: from now on events for these subjects are dropped, and what was stored for them is erased. */
  async optOut(subjects: { kind: string; id: string }[]) {
    let erased = 0;
    for (const s of subjects) {
      const ref = pseudonym(s.kind, s.id);
      await this.prisma.passportGrowthOptOut.upsert({ where: { subjectRef: ref }, create: { subjectRef: ref }, update: {} });
      erased += (await this.prisma.passportGrowthEvent.deleteMany({ where: { subjectRef: ref } })).count;
      erased += (await this.prisma.$executeRaw`DELETE FROM "PassportGrowthEvent" WHERE props->>'personRef' = ${ref}`);
    }
    return { optedOut: subjects.length, eventsErased: erased };
  }
  async optOutSelf(u: AuthUser) { return this.optOut([{ kind: 'ACCOUNT', id: u.sub }, { kind: 'PERSON', id: u.sub }]); }

  private async stored(to: Date): Promise<StoredEvent[]> {
    const rows = await this.prisma.passportGrowthEvent.findMany({ where: { occurredAt: { lt: to } }, take: 500000 });
    return rows.map((r) => ({ type: r.type, subjectRef: r.subjectRef, occurredAt: r.occurredAt, channel: r.channel, synthetic: r.synthetic, staff: r.staff, props: r.props as Record<string, string | boolean>, market: r.market }));
  }
  private window(q: { from?: string; to?: string }) {
    const to = q.to ? new Date(q.to) : new Date(); const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000);
    if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from >= to) throw badRequest('PERIOD_INVALID', 'from must be before to');
    return { from, to };
  }
  private viewOf(v?: string): View { if (v !== undefined && v !== 'COMMERCIAL' && v !== 'TEST_SYNTHETIC') throw badRequest('VIEW_INVALID', 'view must be COMMERCIAL or TEST_SYNTHETIC'); return (v as View) ?? 'COMMERCIAL'; }

  async metrics(q: { from?: string; to?: string; view?: string }) { const w = this.window(q); return computeMetrics(await this.stored(w.to), w, this.viewOf(q.view)); }
  async hypotheses(q: { from?: string; to?: string; view?: string }, now = new Date()) { const w = this.window(q); return evaluateHypotheses(await this.stored(w.to), w, this.viewOf(q.view), now); }
  async costs(q: { from?: string; to?: string; view?: string; attributionWindowDays?: string }) {
    const w = this.window(q); const days = q.attributionWindowDays ? Number(q.attributionWindowDays) : 14;
    if (!Number.isInteger(days) || days < 1 || days > 90) throw badRequest('WINDOW_INVALID', 'attributionWindowDays must be 1 to 90');
    const lines = (await this.prisma.passportGrowthCost.findMany({ where: { occurredAt: { gte: w.from, lt: w.to } } })).map((c): CostLine => ({ category: c.category, amountMinor: c.amountMinor, occurredAt: c.occurredAt, synthetic: c.synthetic }));
    return computeCosts(await this.stored(w.to), lines, w, this.viewOf(q.view), days);
  }
  async addCost(u: AuthUser, b: { category: string; amountMinor: number; occurredAt?: string; channel?: string; synthetic?: boolean }) {
    if (!(COST_CATEGORIES as readonly string[]).includes(b.category)) throw badRequest('CATEGORY_INVALID', `category must be one of ${COST_CATEGORIES.join(', ')}`);
    if (!Number.isInteger(b.amountMinor) || b.amountMinor < 0) throw badRequest('AMOUNT_INVALID', 'amountMinor must be a non-negative integer');
    const row = await this.prisma.passportGrowthCost.create({ data: { category: b.category, amountMinor: b.amountMinor, occurredAt: b.occurredAt ? new Date(b.occurredAt) : new Date(), channel: b.channel ?? null, synthetic: b.synthetic ?? true, createdBy: u.sub } });
    await auditPs(this.prisma, u.sub, 'growth.cost', 'growth-cost', row.id, { category: b.category, synthetic: row.synthetic });
    return { id: row.id };
  }

  // ───────────── sensitivity model ─────────────
  model(params: Partial<ModelParams> | undefined) {
    const v = validateParams(params ?? {});
    if (!v.ok) throw badRequest('PARAMS_INVALID', v.errors.join('; '), { errors: v.errors });
    return runModel(v.params);
  }
  async scenarios() { return { baseline: BASELINE, scenarios: (await this.prisma.passportGrowthScenario.findMany({ orderBy: { name: 'asc' } })).map((s) => ({ id: s.id, name: s.name, version: s.version, params: s.params, updatedAt: s.updatedAt, label: 'MODELED' as const })) }; }
  async saveScenario(u: AuthUser, name: string, params: Partial<ModelParams>) {
    if (!name || name.length > 80) throw badRequest('NAME_INVALID', 'name is required (80 characters at most)');
    const v = validateParams(params ?? {});
    if (!v.ok) throw badRequest('PARAMS_INVALID', v.errors.join('; '), { errors: v.errors });
    const cur = await this.prisma.passportGrowthScenario.findUnique({ where: { name } });
    const row = cur
      ? await this.prisma.passportGrowthScenario.update({ where: { name }, data: { params: v.params as never, version: { increment: 1 } } })
      : await this.prisma.passportGrowthScenario.create({ data: { name, params: v.params as never, createdBy: u.sub } });
    await auditPs(this.prisma, u.sub, 'growth.scenario.save', 'growth-scenario', row.id, { name, version: row.version, before: cur?.params ?? null, after: v.params });
    return { id: row.id, name, version: row.version, result: runModel(v.params) };
  }
  async runScenario(id: string) { const s = await this.prisma.passportGrowthScenario.findUnique({ where: { id } }); if (!s) throw notFound('SCENARIO_NOT_FOUND', 'Scenario not found'); return runModel(s.params as Partial<ModelParams>); }
}
