import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { unavailable } from '@kiorly/platform/common/errors';
import { marketOffsetMinutes } from '@kiorly/platform/common/market-time';
import { MessagingHub } from '@kiorly/platform/messaging/messaging-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { DirectSendService, directKey, type DirectSendMessage } from '../../common/ports/direct-send.service';
import { AssistantAudit } from './assistant.audit';
import { ASSISTANT_USAGE_STORE, type AssistantUsageStore } from './assistant-usage-public';
import type { AssistantPolicy } from './assistant.config';
import { marketDate } from './assistant.lexicon';
import {
  alertCopy,
  crossedThreshold,
  parseAlertEmails,
  parseAlertPhones,
  warnAtBp,
  type CapAlertKind,
} from './assistant.cost-alerts';

export type CostDim = 'TENANT' | 'FEATURE' | 'AGENT';

export type DimReservation = { dim: CostDim; dimKey: string; reservedMinor: number; cap: number };

export type BudgetVerdict =
  | { ok: true; reservations: DimReservation[] }
  | {
      ok: false;
      reason:
        | 'CONVERSATION_TOKENS'
        | 'CONVERSATION_TURNS'
        | 'SUBJECT_DAY'
        | 'MARKET_BREAKER'
        | 'TENANT_COST'
        | 'FEATURE_COST'
        | 'AGENT_COST';
      /** Successful dim reserves that must be released when a later dim fails (compensation). */
      reservations?: DimReservation[];
    };

const reserveFloorMinor = () => Math.max(1, Number(process.env.ASSISTANT_DIM_RESERVE_FLOOR_MINOR ?? 100) || 100);

/**
 * Budgets and the cost breaker (policy ASSISTANT_POLICY): per-turn cap, per-conversation tokens/turns, per-subject daily tokens, and
 * the per-market daily cost cap in minor units (founder default **10_000 EGP** = 1_000_000 minor). At warn threshold (default 80%) and at 100%
 * the breaker trips for the rest of the Cairo day; ops are notified by Email, SMS and WhatsApp when `COST_CAP_ALERT_*` recipients are set.
 */
@Injectable()
export class AssistantCostService {
  private readonly log = new Logger('assistant-cost');
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AssistantAudit,
    private readonly hub: MessagingHub,
    @Optional() private readonly direct?: DirectSendService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  /** The MARKETPLACE owner of AssistantUsageDaily (CP-16a): resolved lazily from the module graph; absent = typed refusal, never a delegate fallback. */
  private usage(): AssistantUsageStore {
    const store = this.moduleRef?.get<AssistantUsageStore>(ASSISTANT_USAGE_STORE, { strict: false });
    if (!store) throw unavailable('ASSISTANT_USAGE_STORE_UNAVAILABLE', 'ASSISTANT_USAGE_STORE_UNAVAILABLE: the owner of the assistant usage counter is not registered');
    return store;
  }

  dayKey(now = new Date()) { return new Date(`${marketDate(now)}T00:00:00Z`); }
  private startOfMarketDay(now = new Date()) { return new Date(this.dayKey(now).getTime() - marketOffsetMinutes(now) * 60_000); }

  async breakerTripped(market: string, now = new Date()): Promise<boolean> {
    const row = await this.usage().find(this.dayKey(now), market);
    return !!row?.breakerTripped;
  }

  private async dimTripped(market: string, dim: CostDim, dimKey: string, now = new Date()): Promise<boolean> {
    if (!dimKey) return false;
    const row = await this.prisma.assistantCostDimDaily.findUnique({
      where: { day_market_dim_dimKey: { day: this.dayKey(now), market, dim, dimKey } },
    });
    return !!row?.breakerTripped;
  }

  async check(o: {
    market: string;
    sub: string | null;
    session: { turns: number; tokenBudgetUsed: number };
    policy: AssistantPolicy;
    now?: Date;
    /** Org / partner tenant key when known (Passport org or Kiorly orgRef hash). */
    tenantKey?: string | null;
    /** Feature key e.g. assistant.booking | assistant.search */
    featureKey?: string | null;
    /** Agent / model / human-desk key */
    agentKey?: string | null;
  }): Promise<BudgetVerdict> {
    const now = o.now ?? new Date(); const b = o.policy.budgets;
    if (await this.breakerTripped(o.market, now)) return { ok: false, reason: 'MARKET_BREAKER' };
    if (o.session.turns >= b.turnsPerConversation) return { ok: false, reason: 'CONVERSATION_TURNS' };
    if (o.session.tokenBudgetUsed >= b.tokensPerConversation) return { ok: false, reason: 'CONVERSATION_TOKENS' };
    if (o.sub) {
      const a = await this.prisma.assistantTurn.aggregate({ _sum: { tokensIn: true, tokensOut: true }, where: { session: { sub: o.sub }, createdAt: { gte: this.startOfMarketDay(now) } } });
      if ((a._sum.tokensIn ?? 0) + (a._sum.tokensOut ?? 0) >= b.tokensPerSubjectDay) return { ok: false, reason: 'SUBJECT_DAY' };
    }
    if (b.costPerTenantDayMinor > 0 && o.tenantKey && (await this.dimTripped(o.market, 'TENANT', o.tenantKey, now))) {
      return { ok: false, reason: 'TENANT_COST' };
    }
    if (b.costPerFeatureDayMinor > 0 && o.featureKey && (await this.dimTripped(o.market, 'FEATURE', o.featureKey, now))) {
      return { ok: false, reason: 'FEATURE_COST' };
    }
    if (b.costPerAgentDayMinor > 0 && o.agentKey && (await this.dimTripped(o.market, 'AGENT', o.agentKey, now))) {
      return { ok: false, reason: 'AGENT_COST' };
    }
    // Estimate → hold: atomically reserve a floor before the model runs. Settlement (actual − reserved)
    // happens in record(); abandoned turns must call releaseReservations().
    const floor = reserveFloorMinor();
    const reservations: DimReservation[] = [];
    const dims: Array<{ dim: CostDim; key?: string | null; cap: number }> = [
      { dim: 'TENANT', key: o.tenantKey, cap: b.costPerTenantDayMinor },
      { dim: 'FEATURE', key: o.featureKey, cap: b.costPerFeatureDayMinor },
      { dim: 'AGENT', key: o.agentKey, cap: b.costPerAgentDayMinor },
    ];
    for (const d of dims) {
      if (!(d.cap > 0 && d.key)) continue;
      const r = await this.reserveDim({
        market: o.market, dim: d.dim, dimKey: d.key, reserveMinor: floor, cap: d.cap, now,
      });
      if (!r.ok) {
        await this.releaseReservations({ market: o.market, reservations, now });
        return { ok: false, reason: r.reason, reservations: [] };
      }
      reservations.push({ dim: d.dim, dimKey: d.key, reservedMinor: floor, cap: d.cap });
    }
    return { ok: true, reservations };
  }

  /**
   * Atomic dim budget reservation when a strict cap is configured (cap > 0).
   * Uses a single SQL upsert that refuses the increment when costMinor + reserve would exceed the cap
   * (or the breaker already tripped). Callers must supply a real dimKey from the request path.
   */
  async reserveDim(o: {
    market: string;
    dim: CostDim;
    dimKey: string;
    reserveMinor: number;
    cap: number;
    now?: Date;
  }): Promise<{ ok: true; costMinor: number } | { ok: false; reason: 'TENANT_COST' | 'FEATURE_COST' | 'AGENT_COST' }> {
    if (!o.dimKey || o.cap <= 0 || o.reserveMinor <= 0) return { ok: true, costMinor: 0 };
    const day = this.dayKey(o.now ?? new Date());
    const reason =
      o.dim === 'TENANT' ? 'TENANT_COST' : o.dim === 'FEATURE' ? 'FEATURE_COST' : 'AGENT_COST';
    // Insert-or-increment only when under cap and breaker open.
    const rows = await this.prisma.$queryRaw<Array<{ costMinor: number }>>`
      INSERT INTO "AssistantCostDimDaily" ("day", "market", "dim", "dimKey", "tokens", "costMinor", "breakerTripped", "updatedAt")
      VALUES (${day}, ${o.market}, ${o.dim}, ${o.dimKey}, 0, ${o.reserveMinor}, false, NOW())
      ON CONFLICT ("day", "market", "dim", "dimKey") DO UPDATE
        SET "costMinor" = "AssistantCostDimDaily"."costMinor" + ${o.reserveMinor},
            "updatedAt" = NOW()
        WHERE "AssistantCostDimDaily"."breakerTripped" = false
          AND "AssistantCostDimDaily"."costMinor" + ${o.reserveMinor} <= ${o.cap}
      RETURNING "costMinor"
    `;
    if (!rows.length) return { ok: false, reason };
    const costMinor = Number(rows[0]!.costMinor);
    if (costMinor >= o.cap) {
      await this.prisma.assistantCostDimDaily.update({
        where: { day_market_dim_dimKey: { day, market: o.market, dim: o.dim, dimKey: o.dimKey } },
        data: { breakerTripped: true },
      });
      await this.audit.record('budget_dim_breaker_tripped', null, {
        kind: 'AssistantDimBudgetBreakerTripped',
        market: o.market,
        dim: o.dim,
        dimKey: o.dimKey,
        costMinor,
        capMinor: o.cap,
      });
    }
    return { ok: true, costMinor };
  }

  /**
   * Release a prior estimate hold (abandoned / failed turn, or multi-dim compensation).
   * Never drops costMinor below 0. Idempotent when releaseMinor exceeds the current balance.
   */
  async releaseDim(o: {
    market: string;
    dim: CostDim;
    dimKey: string;
    releaseMinor: number;
    now?: Date;
  }): Promise<void> {
    if (!o.dimKey || o.releaseMinor <= 0) return;
    const day = this.dayKey(o.now ?? new Date());
    await this.prisma.$executeRaw`
      UPDATE "AssistantCostDimDaily"
      SET "costMinor" = GREATEST(0, "costMinor" - ${o.releaseMinor}),
          "updatedAt" = NOW()
      WHERE "day" = ${day} AND "market" = ${o.market} AND "dim" = ${o.dim} AND "dimKey" = ${o.dimKey}
    `;
  }

  async releaseReservations(o: { market: string; reservations: DimReservation[]; now?: Date }): Promise<void> {
    for (const r of o.reservations) {
      await this.releaseDim({ market: o.market, dim: r.dim, dimKey: r.dimKey, releaseMinor: r.reservedMinor, now: o.now });
    }
  }

  private async recordDim(o: {
    market: string;
    dim: CostDim;
    dimKey: string;
    tokens: number;
    costMinor: number;
    cap: number;
    now: Date;
    /** Prior estimate hold from check(); settle actual without double-counting. */
    reservedMinor?: number;
  }) {
    if (!o.dimKey) return;
    if (o.cap > 0) {
      const held = o.reservedMinor ?? 0;
      const delta = o.costMinor - held;
      if (delta > 0) {
        const reserved = await this.reserveDim({
          market: o.market,
          dim: o.dim,
          dimKey: o.dimKey,
          reserveMinor: delta,
          cap: o.cap,
          now: o.now,
        });
        // The money is already spent: it is recorded even past the cap, and the breaker stops the next turn.
        if (!reserved.ok) {
          await this.prisma.assistantCostDimDaily.update({
            where: { day_market_dim_dimKey: { day: this.dayKey(o.now), market: o.market, dim: o.dim, dimKey: o.dimKey } },
            data: { costMinor: { increment: delta }, breakerTripped: true },
          });
          this.log.warn(`dim cap overrun dim=${o.dim} key=${o.dimKey} actual=${o.costMinor} held=${held}`);
          await this.audit.record('budget_dim_overrun', null, {
            kind: 'AssistantDimBudgetOverrun',
            market: o.market,
            dim: o.dim,
            dimKey: o.dimKey,
            costMinor: o.costMinor,
            reservedMinor: held,
            capMinor: o.cap,
          });
        }
      } else if (delta < 0) {
        await this.releaseDim({ market: o.market, dim: o.dim, dimKey: o.dimKey, releaseMinor: -delta, now: o.now });
      }
      const day = this.dayKey(o.now);
      await this.prisma.assistantCostDimDaily.update({
        where: { day_market_dim_dimKey: { day, market: o.market, dim: o.dim, dimKey: o.dimKey } },
        data: { tokens: { increment: o.tokens } },
      }).catch(() => undefined);
      return;
    }
    const day = this.dayKey(o.now);
    await this.prisma.assistantCostDimDaily.upsert({
      where: { day_market_dim_dimKey: { day, market: o.market, dim: o.dim, dimKey: o.dimKey } },
      create: { day, market: o.market, dim: o.dim, dimKey: o.dimKey, tokens: o.tokens, costMinor: o.costMinor },
      update: { tokens: { increment: o.tokens }, costMinor: { increment: o.costMinor } },
    });
  }

  /** Adds this turn's usage to the session, market day, and optional tenant/feature/agent dimensions. */
  async record(o: {
    market: string;
    sessionId: string;
    tokens: number;
    costMinor: number;
    newConversation: boolean;
    policy: AssistantPolicy;
    now?: Date;
    tenantKey?: string | null;
    featureKey?: string | null;
    agentKey?: string | null;
    /** Estimate holds from check() — settled against actual costMinor (no double-count). */
    reservations?: DimReservation[];
  }) {
    const now = o.now ?? new Date(); const day = this.dayKey(now);
    await this.prisma.assistantSession.update({ where: { id: o.sessionId }, data: { tokenBudgetUsed: { increment: o.tokens }, costMinorUsed: { increment: o.costMinor } } });
    const before = await this.usage().find(day, o.market);
    const prevCost = before?.costMinor ?? 0;
    const row = await this.usage().add({ day, market: o.market, tokens: o.tokens, costMinor: o.costMinor, newConversation: o.newConversation });
    const b = o.policy.budgets;
    const held = (dim: CostDim, key: string) => o.reservations?.find((r) => r.dim === dim && r.dimKey === key)?.reservedMinor ?? 0;
    await this.recordDim({ market: o.market, dim: 'TENANT', dimKey: o.tenantKey ?? '', tokens: o.tokens, costMinor: o.costMinor, cap: b.costPerTenantDayMinor, now, reservedMinor: o.tenantKey ? held('TENANT', o.tenantKey) : 0 });
    await this.recordDim({ market: o.market, dim: 'FEATURE', dimKey: o.featureKey ?? '', tokens: o.tokens, costMinor: o.costMinor, cap: b.costPerFeatureDayMinor, now, reservedMinor: o.featureKey ? held('FEATURE', o.featureKey) : 0 });
    await this.recordDim({ market: o.market, dim: 'AGENT', dimKey: o.agentKey ?? '', tokens: o.tokens, costMinor: o.costMinor, cap: b.costPerAgentDayMinor, now, reservedMinor: o.agentKey ? held('AGENT', o.agentKey) : 0 });
    const cap = b.costPerMarketDayMinor;
    const warnBp = warnAtBp();
    if (cap > 0 && crossedThreshold(prevCost, row.costMinor, cap, warnBp) && !row.breakerTripped) {
      await this.audit.record('budget_cap_warn', null, { kind: 'AssistantBudgetCapWarn', market: o.market, costMinor: row.costMinor, capMinor: cap, warnBp });
      this.log.warn(`AssistantBudgetCapWarn market=${o.market} cost=${row.costMinor}/${cap} bp=${warnBp}`);
      await this.notify({ kind: 'WARN', market: o.market, costMinor: row.costMinor, capMinor: cap, now });
    }
    if (!row.breakerTripped && cap > 0 && row.costMinor >= cap && prevCost < cap) {
      await this.usage().setBreaker(day, o.market, true);
      await this.audit.record('budget_breaker_tripped', null, { kind: 'AssistantBudgetBreakerTripped', market: o.market, costMinor: row.costMinor, breaker: true, capMinor: cap });
      this.log.warn(`AssistantBudgetBreakerTripped market=${o.market} cost=${row.costMinor}/${cap}`);
      await this.notify({ kind: 'TRIPPED', market: o.market, costMinor: row.costMinor, capMinor: cap, now });
      return { tripped: true, warned: false };
    }
    return { tripped: false, warned: cap > 0 && crossedThreshold(prevCost, row.costMinor, cap, warnBp) };
  }

  async reset(market: string, actor: string, now = new Date()) {
    await this.usage().setBreaker(this.dayKey(now), market, false);
    await this.audit.record('budget_breaker_reset', null, { market, actor, breaker: false }, actor);
  }

  /** Fire-and-forget ops alerts on EMAIL + SMS + WhatsApp. Missing recipients → audit only (no throw). */
  private async notify(o: { kind: CapAlertKind; market: string; costMinor: number; capMinor: number; now?: Date }) {
    const emails = parseAlertEmails();
    const phones = parseAlertPhones();
    if (!emails.length && !phones.length) {
      this.log.warn(`cost-cap ${o.kind}: no COST_CAP_ALERT_EMAILS / COST_CAP_ALERT_PHONES configured — ops banner/audit only`);
      return;
    }
    const en = alertCopy({ kind: o.kind, market: o.market, costMinor: o.costMinor, capMinor: o.capMinor, locale: 'en' });
    const ar = alertCopy({ kind: o.kind, market: o.market, costMinor: o.costMinor, capMinor: o.capMinor, locale: 'ar' });
    const body = `${en.body}\n\n---\n${ar.body}`;
    const subject = `${en.subject} | ${ar.subject}`;
    // P12-02-5a sites 7 and 8: `DirectSendService` (PR 646). LOCAL = the hub receives the exact object built below, unchanged, and its answer is untouched;
    // REMOTE = notify.sendDirect (AI_COST_ALERT, fixed SECURITY class, one explicit target per call, hours4 tier). Without an injected helper (a unit that builds
    // the class by hand) a helper around the same hub is used; with the remote flag on and no PortClients it is a typed refusal per job, never a hub call.
    const sender = this.direct ?? new DirectSendService(this.hub);
    const remote = sender.isRemote('AI_COST_ALERT');
    const day = marketDate(o.now ?? new Date());
    const jobs: Promise<unknown>[] = [];
    const send = (channel: 'EMAIL' | 'SMS' | 'WHATSAPP', to: string, msg: DirectSendMessage) => {
      const label = channel === 'EMAIL' ? 'email' : channel;
      // The key is built from the business event (kind, market, market day, cost at the crossing, channel, hashed recipient), never from the body:
      // the cost at the crossing makes a second trip after a reset a new event. `DirectSendService` omits the fixed SECURITY class from the REMOTE request.
      const key = directKey('cost-cap', o.kind, o.market, day, String(o.costMinor), channel, to);
      jobs.push(
        sender.send({ site: 'AI_COST_ALERT', key, msg }).then((r) => {
          // LOCAL answers are untouched and not logged, as today. REMOTE non-ok answers log a code only: never a recipient, body or key.
          if (remote && !r.ok) this.log.warn(`cost-cap ${label} not sent: ${r.queued === true ? 'QUEUED' : (r.error ?? 'SEND_FAILED')}`);
          return r;
        }).catch((e) => this.log.warn(`cost-cap ${label} failed: ${(e as Error)?.message ?? e}`)),
      );
    };
    for (const to of emails) {
      send('EMAIL', to, { channel: 'EMAIL', to, templateId: en.templateId, locale: 'en', subject, body, market: o.market, messageClass: 'SECURITY' });
    }
    for (const to of phones) {
      for (const channel of ['SMS', 'WHATSAPP'] as const) {
        send(channel, to, { channel, to, templateId: en.templateId, locale: 'en', body: body.slice(0, 900), market: o.market, messageClass: 'SECURITY' });
      }
    }
    await Promise.allSettled(jobs);
  }
}
