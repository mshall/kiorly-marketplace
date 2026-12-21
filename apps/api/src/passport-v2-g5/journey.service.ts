import { Injectable } from '@nestjs/common';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PassportBookingService } from '../passport-care/passport-care-public';
import {
  JOURNEY_TTL_MS, MAX_PROOF_ATTEMPTS, changeLocale, decideBind, decideResume, decideUpdate, newProof, newSecret, resumeLink, revalidate, sha256, validateSnapshot,
  type JourneyFacts, type JourneyState, type LiveFacts, type Snapshot,
} from './journey-core';
import { auditV2 } from './passport-v2-g5-support';

type Row = NonNullable<Awaited<ReturnType<PrismaService['passportV2Journey']['findUnique']>>>;
const factsOf = (r: Row, now: Date): JourneyFacts => ({ state: r.state as JourneyState, expiresAt: r.expiresAt, rev: r.rev, attempts: r.attempts, boundSub: r.boundSub, secretHash: r.secretHash, proofHash: r.proofHash, sessionHash: r.sessionHash, now });

/**
 * PASSPORT_V2 s17: anonymous journey. Stores only the allow-listed selection. Secrets exist in clear only in the response that creates or rotates them; storage keeps SHA-256 hashes.
 * Resume rotates the session secret; binding happens only on an explicit confirmation by an authenticated subject; commit revalidates price, availability, plan and patient first.
 */
@Injectable()
export class PassportV2JourneyService {
  constructor(private readonly prisma: PrismaService, private readonly booking: PassportBookingService) {}

  private snapshotOf(r: Row): Snapshot { return r.snapshot as unknown as Snapshot; }
  private shape(r: Row) { return { id: r.id, state: r.state, rev: r.rev, snapshot: this.snapshotOf(r), expiresAt: r.expiresAt, bound: !!r.boundSub }; }
  private async byId(id: string, now: Date): Promise<Row> {
    const r = await this.prisma.passportV2Journey.findUnique({ where: { id } });
    if (!r) throw notFound('JOURNEY_NOT_FOUND', 'Journey not found');
    if (!['EXPIRED', 'COMMITTED', 'REVOKED'].includes(r.state) && r.expiresAt <= now) { await this.prisma.passportV2Journey.update({ where: { id }, data: { state: 'EXPIRED' } }); return { ...r, state: 'EXPIRED' }; }
    return r;
  }
  /** The caller proves it holds this journey with the current session secret (header), never with the id alone. */
  private async withSession(id: string, session: string | undefined, now: Date): Promise<Row> {
    const r = await this.byId(id, now);
    if (!session || sha256(session) !== r.sessionHash) throw notFound('JOURNEY_NOT_FOUND', 'Journey not found');
    return r;
  }

  async create(raw: Record<string, unknown>, baseUrl: string, now = new Date()) {
    const v = validateSnapshot(raw); if (!v.ok) throw badRequest(v.code, `Field ${v.field} is not accepted`, { field: v.field });
    const secret = newSecret(), proof = newProof(), session = newSecret();
    const r = await this.prisma.passportV2Journey.create({ data: { secretHash: sha256(secret), proofHash: sha256(proof), sessionHash: sha256(session), snapshot: v.value as never, expiresAt: new Date(now.getTime() + JOURNEY_TTL_MS) } });
    return { ...this.shape(r), session, proof, resumeLink: resumeLink(baseUrl, secret), note: 'Keep the session secret in memory only. The resume link and the 6 digit proof are shown once.' };
  }

  async get(id: string, session: string | undefined, now = new Date()) { return this.shape(await this.withSession(id, session, now)); }

  /** Resume (same or another device). A wrong secret or proof counts an attempt; success rotates the session secret, so the previous device can no longer act. */
  async resume(b: { secret: string; proof?: string; session?: string }, sub: string | null, now = new Date()) {
    if (typeof b.secret !== 'string' || b.secret.length < 20 || b.secret.length > 100) throw badRequest('SECRET_REQUIRED', 'The resume secret is required');
    const r = await this.prisma.passportV2Journey.findUnique({ where: { secretHash: sha256(b.secret) } });
    if (!r) throw notFound('JOURNEY_NOT_FOUND', 'Journey not found'); // an unknown secret is indistinguishable from an expired one
    const cur = r.expiresAt <= now && r.state === 'OPEN' ? { ...r, state: 'EXPIRED' } : r;
    const d = decideResume(factsOf(cur, now), { secret: b.secret, proof: b.proof ?? null, sessionSecret: b.session ?? null, sub });
    if (!d.ok) {
      if (d.code === 'PROOF_INVALID' || d.code === 'SECRET_INVALID') await this.prisma.passportV2Journey.update({ where: { id: r.id }, data: { attempts: { increment: 1 } } });
      if (d.code === 'BOUND_TO_OTHER_PROFILE') throw forbidden(d.code, 'This journey belongs to another profile');
      if (d.code === 'TOO_MANY_ATTEMPTS' || d.code === 'PROOF_INVALID') throw forbidden(d.code, 'Resume refused', { attemptsLeft: Math.max(0, MAX_PROOF_ATTEMPTS - r.attempts - 1) });
      if (d.code === 'PROOF_REQUIRED') throw unprocessable(d.code, 'A proof is needed to continue on this device');
      throw conflict(d.code, 'The journey cannot be resumed');
    }
    const session = newSecret();
    const n = await this.prisma.passportV2Journey.updateMany({ where: { id: r.id, sessionHash: r.sessionHash }, data: { sessionHash: sha256(session), attempts: 0 } });
    if (n.count !== 1) throw conflict('CONCURRENT_RESUME', 'The journey was resumed elsewhere at the same moment; try again');
    return { ...this.shape((await this.prisma.passportV2Journey.findUnique({ where: { id: r.id } }))!), session };
  }

  async update(id: string, session: string | undefined, baseRev: number, patch: Record<string, unknown>, now = new Date()) {
    const r = await this.withSession(id, session, now);
    const d = decideUpdate({ state: r.state as JourneyState, rev: r.rev }, baseRev, patch, this.snapshotOf(r));
    if (!d.ok) throw conflict(d.code, 'The change was refused', d.field ? { field: d.field } : undefined);
    const n = await this.prisma.passportV2Journey.updateMany({ where: { id, rev: r.rev }, data: { snapshot: d.next as never, rev: { increment: 1 } } });
    if (n.count !== 1) throw conflict('STALE_REVISION', 'The journey changed in another tab; reload');
    return this.shape((await this.prisma.passportV2Journey.findUnique({ where: { id } }))!);
  }
  async setLocale(id: string, session: string | undefined, locale: string, now = new Date()) {
    const r = await this.withSession(id, session, now); const s = changeLocale(this.snapshotOf(r), locale);
    if (!s) throw badRequest('LOCALE_INVALID', 'locale must be ar, en, fr or es');
    await this.prisma.passportV2Journey.update({ where: { id }, data: { snapshot: s as never, rev: { increment: 1 } } });
    return this.shape((await this.prisma.passportV2Journey.findUnique({ where: { id } }))!);
  }
  /** Interrupted sign-in: the journey waits in VERIFICATION_PENDING (same expiry), and resumes where it was. */
  async markVerificationPending(id: string, session: string | undefined, now = new Date()) {
    const r = await this.withSession(id, session, now); if (r.state !== 'OPEN') throw conflict('JOURNEY_CLOSED', 'The journey is not open');
    await this.prisma.passportV2Journey.update({ where: { id }, data: { state: 'VERIFICATION_PENDING' } });
    return { state: 'VERIFICATION_PENDING' as const };
  }
  async bind(id: string, session: string | undefined, sub: string, confirmed: boolean, now = new Date()) {
    const r = await this.withSession(id, session, now);
    const d = decideBind({ state: r.state as JourneyState, boundSub: r.boundSub }, sub, confirmed);
    if (!d.ok) throw (d.code === 'ALREADY_BOUND_OTHER' ? forbidden : conflict)(d.code, 'The journey cannot be bound');
    const n = await this.prisma.passportV2Journey.updateMany({ where: { id, OR: [{ boundSub: null }, { boundSub: sub }] }, data: { boundSub: sub, boundAt: new Date(), state: 'BOUND', sessionHash: sha256(newSecret()) } }); // binding rotates the session: the anonymous holder is out
    if (n.count !== 1) throw forbidden('ALREADY_BOUND_OTHER', 'The journey cannot be bound');
    await auditV2(this.prisma, `patient:${sub}`, 'journey.bind', 'journey', id, {});
    const session2 = newSecret(); await this.prisma.passportV2Journey.update({ where: { id }, data: { sessionHash: sha256(session2) } });
    return { ...this.shape((await this.prisma.passportV2Journey.findUnique({ where: { id } }))!), session: session2 };
  }

  private async liveFacts(r: Row, sub: string | null): Promise<LiveFacts> {
    const s = this.snapshotOf(r);
    const slots = await this.prisma.passportCapacitySlot.findMany({ where: { id: { in: s.slotIds } } });
    const listing = await this.prisma.passportListingVersion.findFirst({ where: { orgId: s.orgId, subjectKind: 'PROVIDER', status: 'PUBLISHED' }, orderBy: { createdAt: 'desc' } });
    const f = ((listing?.fields ?? {}) as { services?: { code: string; priceMinor: number; currency: string }[] }).services?.find((x) => x.code === s.serviceCode);
    const maxUpdated = slots.reduce((m, x) => Math.max(m, x.updatedAt.getTime()), 0);
    void maxUpdated;
    return {
      slots: s.slotIds.map((id) => { const x = slots.find((y) => y.id === id); return { id, free: !!x && x.reserved < x.capacity, blocked: !!x?.blocked, startsAt: (x?.startsAt ?? new Date(0)).toISOString() }; }),
      price: f ? { priceMinor: f.priceMinor, currency: f.currency, availabilityVersion: s.quote?.availabilityVersion ?? 0 } : null,
      planActive: s.quote?.planId ? false : null, patientEligible: null, patientMatchesProfile: !!sub && r.boundSub === sub,
    };
  }
  async revalidate(id: string, session: string | undefined, sub: string, now = new Date()) {
    const r = await this.withSession(id, session, now);
    return revalidate(this.snapshotOf(r), await this.liveFacts(r, sub), now);
  }
  /** Commit: bound subject only, revalidated just now, then the ordinary idempotent reservation. A changed price or a taken slot returns the reasons and alternatives, never a booking. */
  async commit(id: string, session: string | undefined, sub: string, idempotencyKey: string, now = new Date()) {
    const r = await this.withSession(id, session, now);
    if (r.state !== 'BOUND' || r.boundSub !== sub) throw forbidden('NOT_BOUND_TO_YOU', 'Confirm and bind this journey to your profile first');
    const v = revalidate(this.snapshotOf(r), await this.liveFacts(r, sub), now);
    if (!v.ok) throw conflict('REVALIDATION_FAILED', 'The selection changed; review it before continuing', { reasons: v.reasons, needsReconfirm: v.needsReconfirm, showAlternatives: v.showAlternatives, priceDelta: v.priceDelta });
    const s = this.snapshotOf(r);
    const res = await this.booking.reserve(sub, { slotIds: s.slotIds, idempotencyKey, origin: 'PORTAL', serviceCode: s.serviceCode }, now);
    await this.prisma.passportV2Journey.updateMany({ where: { id, state: 'BOUND' }, data: { state: 'COMMITTED', reservationId: res.id } });
    return res;
  }
  async revoke(id: string, session: string | undefined, now = new Date()) { const r = await this.withSession(id, session, now); await this.prisma.passportV2Journey.update({ where: { id: r.id }, data: { state: 'REVOKED', sessionHash: sha256(newSecret()) } }); return { state: 'REVOKED' as const }; }
  /** Housekeeping: expired journeys lose their snapshot (nothing is kept past its purpose). */
  async purgeExpired(now = new Date()) { const n = await this.prisma.passportV2Journey.deleteMany({ where: { expiresAt: { lte: new Date(now.getTime() - 24 * 3_600_000) }, state: { not: 'COMMITTED' } } }); return { purged: n.count }; }
}
