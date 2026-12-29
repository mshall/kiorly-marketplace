import { Inject, Injectable, OnModuleInit, Optional, forwardRef } from '@nestjs/common';
import { CONSENT_READ_PORT, readConsentState, type ConsentReadPortLike, type ConsentStateDecisionReason } from '../../common/ports/consent-reads';
import { PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads, BOOKING_INTENT_READS, type BookingIntentReads, BOOKING_INTENT_TX, type BookingIntentTxPort } from '@kiorly/platform/common/ports/owner-reads.port';
import { ACQUISITION_ORIGINS, type AcquisitionBlock, type AcquisitionOrigin } from '@kiorly/contracts';
import { forbidden, badRequest } from '@kiorly/platform/common/errors';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { newId } from '@kiorly/platform/common/ids';
import { subRefOf } from '@kiorly/platform/common/privacy-hash';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { ConsentService } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { verifyAnyLinkToken } from '../consent/link-token';
import { LinkRegistryService } from '../links/link-registry.service';
import { FraudSignalService } from '../fraud/touch-rules';
import { growthError } from '../growth-errors';
import { GROWTH_FAILURE, recordGrowthFailure } from '../growth-failures';
import { GROWTH_DEFAULT_MARKET, GROWTH_FLAG } from '../growth-flags';
import { linkTokenKey, providerLinkTouchSecret } from '../growth-secrets';
import { decide, maxWindowMs, type Decision, type DecisionBooking, type DecisionPolicy, type DecisionTouch } from './decide';
import { AttributionPolicyResolver, toDecisionPolicy, type AttributionPolicyPayload } from './policy';

export const ATTRIBUTION_INTERNAL_EVENTS = ['AttributionAssigned', 'PatientAcquisitionRecorded'] as const;

export interface DecideForBookingInput {
  bookingId: string;
  /** The `kxv` cookie value read by the booking request (only when the person consented; the service double-checks withdrawal). */
  visitorKey?: string | null;
  /** The `lt` token the booking request carried (same session). */
  ltToken?: string | null;
  market?: string;
}
export interface StoredDecision { id: string; bookingId: string; origin: AcquisitionOrigin; reasonCode: string; policyVersionId: string; inputsHash: string; created: boolean }

const iso = (d: Date) => d.toISOString();
const asTouch = (t: { id: string; kind: string; providerOrgRef: string | null; occurredAt: Date; dwellMs: number | null }): DecisionTouch => ({ id: t.id, kind: t.kind, providerOrgRef: t.providerOrgRef, occurredAt: iso(t.occurredAt), dwellMs: t.dwellMs });

/** Infrastructure/read failure reasons — never an owner consent decision. NO_GRANT (withdrawal) and NO_ROW (zero rows) are owner tri-state answers (Q-693 Option A). */
const CONSENT_READ_FAILURE_REASONS: ReadonlySet<ConsentStateDecisionReason> = new Set<ConsentStateDecisionReason>(['TIMEOUT', 'PORT_ERROR', 'MALFORMED_ANSWER', 'INVALID_INPUT']);

/**
 * Attribution core service (GRW-P1-B): gathers the facts, calls the PURE decide() and persists the immutable decision, once per (booking, policy version).
 * It never changes how much anyone pays: the Clinic reads the origin and can only REMOVE its fee for PROVIDER_LED (ARCH 6.4). Flag OFF
 * (`growth.attribution`) = no decision is made and the booking stays UNATTRIBUTED, exactly as before the engine existed.
 */
@Injectable()
export class AttributionService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService, private readonly policies: AttributionPolicyResolver, private readonly flags: FlagsService, private readonly outbox: OutboxService,
    // forwardRef: patient -> market -> growth (flag keys) -> patient is a file-level import cycle; the lazy reference resolves it
    @Inject(forwardRef(() => ConsentService)) private readonly consents: ConsentService, private readonly fraud: FraudSignalService, private readonly links: LinkRegistryService, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads, @Inject(BOOKING_INTENT_READS) private readonly bookingReads: BookingIntentReads, @Inject(BOOKING_INTENT_TX) private readonly bookingTx: BookingIntentTxPort, @Inject(SVC.booking) private readonly booking: ServiceHandles['booking'], @Optional() @Inject(CONSENT_READ_PORT) private readonly consentPort?: ConsentReadPortLike) {}

  /** Internal events have no consumer yet (analytics rollups in package J read the tables); a no-op handler keeps the outbox clean instead of dead-lettering them. */
  onModuleInit() { for (const t of ATTRIBUTION_INTERNAL_EVENTS) this.outbox.register(t, async () => undefined); }

  async decideForBooking(i: DecideForBookingInput): Promise<StoredDecision | null> {
    const market = i.market ?? GROWTH_DEFAULT_MARKET;
    const booking = await this.bookingReads.findUnique({ where: { id: i.bookingId }, select: { id: true, sub: true, providerId: true, clinicId: true, clinicianId: true, tenantId: true, channel: true, createdAt: true } });
    if (!booking) throw growthError('GROWTH_EVIDENCE_NOT_FOUND', 'Booking not found');
    const orgId = booking.tenantId ?? (await this.providerReads.findUnique({ where: { id: booking.providerId }, select: { tenantId: true } }))?.tenantId ?? '';
    // A flag-check ERROR is not "flag OFF": swallowing it would silently leave a provider-led booking UNATTRIBUTED (a fee the Clinic would then charge). It propagates; the booking caller logs, counts and continues.
    let on: boolean;
    try { on = await this.flags.isEnabled(GROWTH_FLAG.ATTRIBUTION, { market, ...(orgId ? { orgId } : {}) }); }
    catch (e) { recordGrowthFailure(GROWTH_FAILURE.ATTRIBUTION_FLAG_CHECK); throw e; }
    if (!on) return null;

    const { policy, payload } = await this.policies.decisionPolicy(market, booking.createdAt);
    const existing = await this.prisma.growthAttributionDecision.findFirst({ where: { bookingId: booking.id, policyVersionId: policy.versionId, supersedesId: null } });
    if (existing) { await this.link(booking.id, existing.id, existing.origin); return this.stored(existing, false); } // heals a stamp lost between commit and the remote write

    const touches = await this.touchesFor(booking, i.visitorKey ?? null, policy, market);
    const lt = i.ltToken ? verifyAnyLinkToken({ kxl1: linkTokenKey(), provider: providerLinkTouchSecret() }, i.ltToken, booking.createdAt.getTime()) : null;
    // a verified token proves its organisation; the code-to-organisation registry must not disagree (a code belongs to one organisation) and the Clinic must not have revoked or paused the code (link registry, contracts 1.11.0)
    const ltValid = !!(lt && lt.ok && orgId && lt.claims.org === orgId && ['REGISTERED', 'KNOWN'].includes(await this.links.confirm(lt.claims.code, lt.claims.org, market)));
    const input: DecisionBooking = { id: booking.id, orgId, clinicId: booking.clinicId, doctorId: booking.clinicianId, createdAt: iso(booking.createdAt), channel: booking.channel, ltValidForOrg: ltValid };
    const d = decide(input, touches.map(asTouch), policy);
    const row = await this.persist(booking.id, booking.sub, market, input, d, policy, payload, touches);
    if (row.created) await this.fraud.onDecision(orgId); // best effort and cheap; awaited so no query outlives the request
    return row;
  }

  async touchesFor(b: { sub: string; createdAt: Date }, visitorKey: string | null, policy: DecisionPolicy, market: string) {
    // Q-309 S3b: start the consent tri-state port read before the touch and link-registry queries so its round trips overlap them (fail closed on port error).
    // Consent answers are NEVER cached across calls: a withdrawal or new grant must apply to the very next decision.
    const consentP = readConsentState(this.consentPort, { sub: b.sub, purpose: 'ANALYTICS_MEASUREMENT' });
    consentP.catch(() => undefined);
    const or: Array<{ visitorKey?: string; sub?: string }> = [{ sub: b.sub }];
    if (visitorKey) or.push({ visitorKey });
    const rows = await this.prisma.growthTouchpoint.findMany({
      where: { market, OR: or, occurredAt: { lt: b.createdAt, gte: new Date(b.createdAt.getTime() - maxWindowMs(policy)) } },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }], take: 500,
    });
    // link registry (contracts 1.11.0): a touch of a link the Clinic has since revoked or paused never decides a NEW booking (removal only; written decisions are untouched)
    const codes = [...new Set(rows.map((t) => t.linkCode).filter((c): c is string => !!c))];
    const dead = codes.length ? new Set((await this.prisma.growthAcquisitionSource.findMany({ where: { market, sourceKind: 'PROVIDER_LINK', sourceRef: { in: codes }, linkStatus: { not: 'ACTIVE' } }, select: { sourceRef: true } })).map((x) => x.sourceRef)) : new Set<string>();
    if (dead.size) rows.splice(0, rows.length, ...rows.filter((t) => !(t.linkCode && dead.has(t.linkCode))));
    // Q-693 Option A (IR option 1 pre-PR cutoff parity): NO_ROW (zero rows, never gated on PatientProfile) and GRANTED KEEP all touches; NO_GRANT (explicit
    // withdrawal) keeps ONLY touches with `occurredAt` strictly AFTER the withdrawal row's `rowCreatedAt` (`rowCreatedAtMs`) and drops `occurredAt <= rowCreatedAt`.
    // Port `asOf` is a read clock and is never the cutoff. A port failure (or a missing/invalid cutoff) is NEVER NO_ROW: throw CONSENT_READ_UNAVAILABLE
    // before decide/persist so no final attribution row is written and a later retry can decide. Also covers touchesOfProduct (persists only after return).
    const consent = await consentP;
    if (CONSENT_READ_FAILURE_REASONS.has(consent.reason)) {
      const err = new Error(`consent tri-state port read failed (${consent.reason}); attribution deferred without persisting a decision`) as Error & { code: string };
      err.code = 'CONSENT_READ_UNAVAILABLE';
      throw err;
    }
    if (consent.state === 'NO_GRANT') {
      const cut = consent.rowCreatedAtMs;
      if (cut === null || !Number.isFinite(cut)) {
        const err = new Error('consent tri-state NO_GRANT answer lacks a finite rowCreatedAt cutoff; attribution deferred without persisting a decision') as Error & { code: string };
        err.code = 'CONSENT_READ_UNAVAILABLE';
        throw err;
      }
      return rows.filter((t) => t.occurredAt.getTime() > cut);
    }
    return rows;
  }

  /** Stamps the decision on the booking (idempotent: only while it carries no decision yet). Outside any transaction of ours. */
  private async link(bookingId: string, decisionId: string, origin: string) {
    await this.bookingTx.updateMany(undefined, { where: { id: bookingId, attributionDecisionId: null }, data: { acquisitionOrigin: origin as never, attributionDecisionId: decisionId } });
  }

  private async persist(bookingId: string, sub: string, market: string, input: DecisionBooking, d: Decision, policy: DecisionPolicy, payload: AttributionPolicyPayload, touches: Array<{ id: string; kind: string }>): Promise<StoredDecision> {
    const kindOf = new Map(touches.map((t) => [t.id, t.kind]));
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const r = await tx.growthAttributionDecision.create({
          data: {
            market, bookingId, origin: d.origin, reasonCode: d.reasonCode, policyVersionId: policy.versionId, inputsHash: d.inputsHash, evidenceTouchIds: d.consideredTouchIds,
            firstTouchId: d.firstTouchId, lastTouchId: d.lastTouchId, lastNonDirectTouchId: d.lastNonDirectTouchId, winningTouchId: d.winningTouchId,
            bookingSnapshot: { booking: input, precedence: policy.precedence, policyPayload: payload } as never,
          },
        });
        await this.outbox.enqueue(tx, { type: 'AttributionAssigned', aggregateType: 'BookingIntent', aggregateId: bookingId, payload: { bookingId, decisionId: r.id, origin: d.origin, reason: d.reasonCode, policyVersion: policy.versionId, market, decidedAt: r.createdAt.toISOString() }, dedupeKey: `AttributionAssigned:${r.id}` });
        const srcKind = d.winningTouchId ? kindOf.get(d.winningTouchId) ?? 'DIRECT' : input.channel === 'CLINIC_LINK' || input.ltValidForOrg ? 'PROVIDER_LINK' : 'DIRECT';
        // first time this person receives an acquisition origin (one per subject, whatever the booking)
        // ON CONFLICT DO NOTHING, not a caught unique violation: inside a transaction a failed statement would abort it and silently roll the decision back
        await tx.$executeRaw`INSERT INTO "OutboxEvent" ("id","type","aggregateType","aggregateId","target","payload","status","attempts","nextAttemptAt","dedupeKey","createdAt")
          VALUES (${newId('evt')}, 'PatientAcquisitionRecorded', 'Patient', ${subRefOf(sub)}, 'INTERNAL', ${JSON.stringify({ origin: d.origin, sourceKind: srcKind, market, recordedAt: r.createdAt.toISOString() })}::jsonb, 'PENDING', 0, now(), ${`PatientAcquisitionRecorded:${subRefOf(sub)}`}, now())
          ON CONFLICT ("dedupeKey") DO NOTHING`;
        return r;
      });
      await this.link(bookingId, row.id, d.origin); // after commit: the booking row belongs to the provider service, so the stamp is one keyed remote write, never held inside this transaction
      return this.stored(row, true);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') { // a concurrent request wrote it first: the decision is unique per (booking, policy version)
        const won = await this.prisma.growthAttributionDecision.findFirst({ where: { bookingId, policyVersionId: policy.versionId, supersedesId: null } });
        if (won) { await this.link(bookingId, won.id, won.origin); return this.stored(won, false); }
      }
      throw e;
    }
  }

  private stored(r: { id: string; bookingId: string; origin: string; reasonCode: string; policyVersionId: string; inputsHash: string }, created: boolean): StoredDecision {
    return { id: r.id, bookingId: r.bookingId, origin: r.origin as AcquisitionOrigin, reasonCode: r.reasonCode, policyVersionId: r.policyVersionId, inputsHash: r.inputsHash, created };
  }

  /** The newest decision of a booking (a correction supersedes the one it replaces). */
  async latest(bookingId: string) { return this.latestIn(this.prisma, bookingId); }

  private async latestIn(db: Pick<PrismaService, 'growthAttributionDecision'>, bookingId: string) {
    const rows = await db.growthAttributionDecision.findMany({ where: { bookingId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const superseded = new Set(rows.map((r) => r.supersedesId).filter(Boolean));
    return rows.filter((r) => !superseded.has(r.id)).pop() ?? null;
  }

  /** The additive `acquisition` block Kiorly sends to the Clinic on POST /marketplace/v1/bookings (contracts 1.10.0). Package C attaches it. */
  async acquisitionBlock(bookingId: string): Promise<AcquisitionBlock | null> {
    const d = await this.latest(bookingId);
    if (!d) return null;
    const winner = d.winningTouchId ? await this.prisma.growthTouchpoint.findUnique({ where: { id: d.winningTouchId }, select: { kind: true, linkCode: true, sourceId: true, occurredAt: true } }) : null;
    return { origin: d.origin as AcquisitionOrigin, decisionId: d.id, policyVersion: d.policyVersionId, reason: d.reasonCode, evidenceHash: d.inputsHash, ...(winner ? { touch: { kind: winner.kind, ref: winner.linkCode ?? winner.kind, at: iso(winner.occurredAt) } } : {}) };
  }

  /**
   * Authorised override (super admin only), appended as a NEW decision that supersedes the latest; nothing is edited. A correction may only REMOVE a fee
   * (toward PROVIDER_LED) or move between the two chargeable classes: PROVIDER_LED can never be turned into a chargeable origin (ARCH 6.4).
   */
  async correct(actor: { sub: string; roles: string[] }, bookingId: string, c: { origin: AcquisitionOrigin; note: string }) {
    if (!actor.roles.includes('super_admin')) throw forbidden('FORBIDDEN_ROLE', 'Insufficient role', { required: ['super_admin'] });
    if (!(ACQUISITION_ORIGINS as readonly string[]).includes(c.origin)) throw badRequest('INVALID_ORIGIN', 'origin must be PROVIDER_LED, MARKETPLACE or UNATTRIBUTED');
    if (!c.note || c.note.trim().length < 10) throw badRequest('NOTE_REQUIRED', 'A reason of at least 10 characters is required for an override');
    const row = await this.prisma.$transaction(async (tx) => {
      // Serialise corrections of ONE booking on the MARKETPLACE side (the BookingIntent row belongs to the provider's database, so it cannot be locked here), and read the head decision
      // INSIDE the lock, so two concurrent corrections are judged against the true head. The row update is the provider's keyed command below (it locks and updates in ITS own transaction).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`attr-correct:${bookingId}`}))`;
      const cur = await this.latestIn(tx as unknown as PrismaService, bookingId);
      if (!cur) throw growthError('GROWTH_EVIDENCE_NOT_FOUND', 'No decision exists for this booking');
      if (cur.origin === 'PROVIDER_LED' && c.origin !== 'PROVIDER_LED') throw forbidden('CORRECTION_CANNOT_ADD_FEE', 'Evidence can only remove a fee, never add one: a provider-led decision cannot be turned into a chargeable one');
      if (cur.origin === c.origin) throw badRequest('NO_CHANGE', 'The decision already has this origin');
      const r = await tx.growthAttributionDecision.create({ data: { market: cur.market, bookingId, origin: c.origin, reasonCode: 'MANUAL_CORRECTION', policyVersionId: cur.policyVersionId, inputsHash: cur.inputsHash, evidenceTouchIds: cur.evidenceTouchIds, firstTouchId: cur.firstTouchId, lastTouchId: cur.lastTouchId, lastNonDirectTouchId: cur.lastNonDirectTouchId, winningTouchId: cur.winningTouchId, bookingSnapshot: cur.bookingSnapshot as never, supersedesId: cur.id, actor: actor.sub, note: c.note.trim().slice(0, 500) } });
      await tx.auditLog.create({ data: { actor: actor.sub, action: 'growth.attribution.correct', resource: 'GrowthAttributionDecision', resourceId: r.id, metadata: { bookingId, from: cur.origin, to: c.origin, supersedes: cur.id } as never } });
      await this.outbox.enqueue(tx, { type: 'AttributionAssigned', aggregateType: 'BookingIntent', aggregateId: bookingId, payload: { bookingId, decisionId: r.id, origin: c.origin, reason: 'MANUAL_CORRECTION', policyVersion: cur.policyVersionId, market: cur.market, decidedAt: r.createdAt.toISOString() }, dedupeKey: `AttributionAssigned:${r.id}` });
      // one keyed command (attr-correct:<decisionId>): a retry replays, a failure rolls the marketplace rows back with this transaction
      await (this.booking as unknown as { applyAttributionCorrection(bookingId: string, origin: string, decisionId: string): Promise<{ updated: boolean }> }).applyAttributionCorrection(bookingId, c.origin, r.id);
      return r;
    }, { maxWait: 10_000, timeout: 20_000 }).catch((e) => {
      // backstop only: the row lock makes this unreachable for corrections; the partial unique index on supersedesId stays the last arbiter. ONLY that index means
      // "corrected concurrently": any other unique violation is a different fault and must surface as itself (it used to be mislabelled the same way and hid a stale index).
      if ((e as { code?: string }).code === 'P2002' && JSON.stringify((e as { meta?: unknown }).meta ?? '').includes('GrowthAttributionDecision_one_correction_idx')) throw growthError('GROWTH_CONFIG_TRANSITION_FORBIDDEN', 'The decision was corrected concurrently: reload and retry');
      throw e;
    });
    return this.stored(row, true);
  }

  /**
   * Replays the pure function on the STORED inputs (booking snapshot, policy payload as it was, the stored touch rows) and compares with the stored decision.
   * `matches` is the determinism SLI (must be 100 %). A correction is a different thing and is skipped (its origin is a human's, not the function's).
   */
  async replay(decisionId: string) {
    const d = await this.prisma.growthAttributionDecision.findUnique({ where: { id: decisionId } });
    if (!d) throw growthError('GROWTH_EVIDENCE_NOT_FOUND', 'Decision not found');
    if (d.supersedesId || !d.bookingSnapshot) return { matches: true, skipped: true as const, reason: 'CORRECTION_OR_NO_SNAPSHOT' };
    const snap = d.bookingSnapshot as unknown as { booking: DecisionBooking; precedence: DecisionPolicy['precedence']; policyPayload: AttributionPolicyPayload };
    const touches = await this.prisma.growthTouchpoint.findMany({ where: { id: { in: d.evidenceTouchIds } } });
    const again = decide(snap.booking, touches.map(asTouch), toDecisionPolicy(d.policyVersionId, snap.policyPayload));
    const matches = again.origin === d.origin && again.reasonCode === d.reasonCode && again.inputsHash === d.inputsHash && (again.winningTouchId ?? null) === (d.winningTouchId ?? null);
    return { matches, skipped: false as const, stored: { origin: d.origin, reasonCode: d.reasonCode, inputsHash: d.inputsHash }, replayed: { origin: again.origin, reasonCode: again.reasonCode, inputsHash: again.inputsHash } };
  }
}
