import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads, PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { EXTERNAL_CALENDAR_MAX_AGE_MS, isExternalStale } from './booking-core';
import {
  CURRENT_TERMS_VERSION, EDITABLE, SUBJECT_KINDS, canMove, computeReadiness, diffListing, hasMaterialChange, publicProjection, rubricUsable, snapshotHash, staleWarnings, validateFields,
  type AlternateRubric, type ListingFacts, type ListingFields, type ListingStatus, type SubjectKind,
} from './listing-core';

type Row = NonNullable<Awaited<ReturnType<PrismaService['passportListingVersion']['findUnique']>>>;
const asFields = (v: unknown): ListingFields => (v && typeof v === 'object' && !Array.isArray(v) ? (v as ListingFields) : {});
const SUBJECT_REF = /^[A-Za-z0-9_.:-]{1,120}$/;

/**
 * Private versioned listing projections (PASSPORT_SCALE_01 s09). Nothing here lists anybody automatically: a version becomes public only after the provider's explicit consent,
 * an approval by a DIFFERENT person than the submitter, and every hard gate evaluated against live server facts at the moment of publishing and again on every public read.
 */
@Injectable()
export class PassportListingService {
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  /** Server-side facts: the provider cannot edit these. Unknown means the gate is closed. */
  async facts(orgId: string, kind: SubjectKind, ref: string, row?: Pick<Row, 'termsVersion' | 'consentBy' | 'consentAt' | 'version'>, now = new Date()): Promise<ListingFacts> {
    let verification: ListingFacts['verification'] = 'UNKNOWN';
    let license: ListingFacts['license'] = 'UNKNOWN';
    const lab = await this.providerOwned.labFacilityRecord.findFirst({ where: { labId: ref } });
    const img = lab ? null : await this.providerOwned.imagingFacilityRecord.findFirst({ where: { facilityId: ref } });
    if (lab) {
      verification = (lab.verification as ListingFacts['verification']) ?? 'UNKNOWN';
      license = !lab.licenceNo ? 'MISSING' : lab.accreditationValidUntil && lab.accreditationValidUntil <= now ? 'EXPIRED' : 'VALID';
    } else if (img) {
      verification = (img.verification as ListingFacts['verification']) ?? 'UNKNOWN';
      license = !img.licenceNo ? 'MISSING' : img.licenceValidUntil && img.licenceValidUntil <= now ? 'EXPIRED' : 'VALID';
    } else {
      const p = await this.providerReads.findFirst({ where: kind === 'PRACTITIONER' ? { id: ref } : { clinicId: ref, status: 'LIVE' } });
      if (p) { verification = p.status === 'LIVE' && p.verificationRegister ? 'VERIFIED' : 'NOT_VERIFIED'; license = p.verificationRegister ? 'VALID' : 'MISSING'; }
    }
    const horizon = new Date(now.getTime() + 14 * 86_400_000);
    const slots = await this.prisma.passportCapacitySlot.findMany({ where: { orgId, blocked: false, startsAt: { gt: now, lte: horizon } }, select: { startsAt: true, reserved: true, capacity: true }, take: 2000 });
    const days = new Set(slots.filter((s) => s.reserved < s.capacity).map((s) => s.startsAt.toISOString().slice(0, 10)));
    const cals = await this.prisma.passportExternalCalendar.findMany({ where: { orgId } });
    const anySlots = (await this.prisma.passportCapacitySlot.count({ where: { orgId } })) > 0;
    const hold = await this.prisma.passportSafetyHold.count({ where: { subjectKind: kind, subjectRef: ref, releasedAt: null } });
    const orgHold = await this.prisma.passportSafetyHold.count({ where: { subjectKind: 'PROVIDER', subjectRef: orgId, releasedAt: null } });
    return {
      verification, license, termsAcceptedVersion: row?.termsVersion ?? null,
      consent: row?.consentAt && row.consentBy ? { at: row.consentAt.toISOString(), by: row.consentBy, listingVersion: row.version } : null,
      safetyHold: hold + orgHold > 0, liveCapacityDays: days.size, operationalIntegration: anySlots || cals.length > 0,
      calendarFresh: cals.length === 0 ? anySlots : cals.every((c) => !isExternalStale(c.syncedAt, now, EXTERNAL_CALENDAR_MAX_AGE_MS)),
    };
  }

  private async view(r: Row, now = new Date()) {
    const f = asFields(r.fields);
    const facts = await this.facts(r.orgId, r.subjectKind as SubjectKind, r.subjectRef, r, now);
    const rubric = rubricUsable(r.alternateRubric as AlternateRubric | null) ? (r.alternateRubric as AlternateRubric) : null;
    const readiness = computeReadiness(f, facts, { listingVersion: r.version, rubric });
    const source = asFields(r.sourceFields);
    return {
      id: r.id, subjectKind: r.subjectKind, subjectRef: r.subjectRef, version: r.version, status: r.status, fields: f, readiness,
      fieldErrors: validateFields(f), diffFromSource: diffListing(source, f),
      stale: staleWarnings({ draftSourceHash: r.sourceHash, currentSourceHash: snapshotHash(source), updatedAt: r.updatedAt, now, calendarFresh: facts.calendarFresh }),
      preview: publicProjection(f, { sponsored: r.sponsored }),
      submittedBy: r.submittedBy, approvedBy: r.approvedBy, approvedAt: r.approvedAt, consentAt: r.consentAt, publishedAt: r.publishedAt,
    };
  }

  private async log(listingId: string, action: string, actor: string, detail?: Record<string, unknown>) {
    await this.prisma.passportListingEvent.create({ data: { listingId, action, actor, detail: (detail ?? {}) as never } });
  }
  private async own(orgId: string, id: string): Promise<Row> {
    const r = await this.prisma.passportListingVersion.findUnique({ where: { id } });
    if (!r || r.orgId !== orgId) throw notFound('LISTING_NOT_FOUND', 'Listing not found'); // another organisation's id is the same 404
    return r;
  }
  private checkSubject(kind: string, ref: string) {
    if (!(SUBJECT_KINDS as readonly string[]).includes(kind)) throw badRequest('INVALID_SUBJECT_KIND', 'subjectKind must be PROVIDER, BRANCH or PRACTITIONER');
    if (!SUBJECT_REF.test(ref)) throw badRequest('INVALID_SUBJECT_REF', 'subjectRef is invalid');
  }

  /** Create or edit a draft. Editing a version that is not live resets it to DRAFT and clears submission, approval and consent; editing a live one creates the next version and leaves the live one untouched. */
  async saveDraft(orgId: string, actor: string, b: { subjectKind: string; subjectRef: string; fields: ListingFields; source?: ListingFields }) {
    this.checkSubject(b.subjectKind, b.subjectRef);
    const errs = validateFields(b.fields ?? {});
    if (errs.some((e) => e.code === 'NOT_PUBLISHABLE_FIELD')) throw badRequest('NOT_PUBLISHABLE_FIELD', 'Licence documents and other non-publishable fields cannot be part of a listing', { fieldErrors: errs.filter((e) => e.code === 'NOT_PUBLISHABLE_FIELD') });
    const latest = await this.prisma.passportListingVersion.findFirst({ where: { subjectKind: b.subjectKind, subjectRef: b.subjectRef }, orderBy: { version: 'desc' } });
    if (latest && latest.orgId !== orgId) throw notFound('LISTING_NOT_FOUND', 'Listing not found');
    const source = b.source ? asFields(b.source) : latest ? asFields(latest.sourceFields) : {};
    let row: Row;
    if (latest && (EDITABLE as string[]).includes(latest.status)) {
      const material = hasMaterialChange(asFields(latest.fields), b.fields);
      row = await this.prisma.passportListingVersion.update({
        where: { id: latest.id },
        data: { fields: b.fields as never, sourceFields: source as never, sourceHash: snapshotHash(source), status: 'DRAFT', submittedBy: null, submittedAt: null, approvedBy: null, approvedAt: null, consentBy: null, consentAt: null },
      });
      await this.log(row.id, material ? 'EDITED_MATERIAL_APPROVAL_INVALIDATED' : 'EDITED', actor);
    } else {
      row = await this.prisma.passportListingVersion.create({
        data: { orgId, subjectKind: b.subjectKind, subjectRef: b.subjectRef, version: (latest?.version ?? 0) + 1, fields: b.fields as never, sourceFields: source as never, sourceHash: snapshotHash(source), alternateRubric: (latest?.alternateRubric ?? undefined) as never, sponsored: latest?.sponsored ?? false },
      });
      await this.log(row.id, 'DRAFT_CREATED', actor, { basedOn: latest?.version ?? null });
    }
    const v = await this.view(row);
    await this.prisma.passportListingVersion.update({ where: { id: row.id }, data: { score: v.readiness.score, readiness: v.readiness as never, formulaVersion: v.readiness.formulaVersion } });
    return v;
  }

  async get(orgId: string, id: string) { return this.view(await this.own(orgId, id)); }
  async list(orgId: string) {
    const rows = await this.prisma.passportListingVersion.findMany({ where: { orgId }, orderBy: [{ subjectKind: 'asc' }, { subjectRef: 'asc' }, { version: 'desc' }], take: 200 });
    return rows.map((r) => ({ id: r.id, subjectKind: r.subjectKind, subjectRef: r.subjectRef, version: r.version, status: r.status, score: r.score, formulaVersion: r.formulaVersion, publishedAt: r.publishedAt }));
  }
  async events(orgId: string, id: string) { await this.own(orgId, id); return this.prisma.passportListingEvent.findMany({ where: { listingId: id }, orderBy: { createdAt: 'asc' } }); }

  async submit(orgId: string, actor: string, id: string) {
    const r = await this.own(orgId, id);
    const errs = validateFields(asFields(r.fields));
    if (errs.length) throw badRequest('FIELD_ERRORS', 'Fix the field errors before submitting', { fieldErrors: errs });
    if (!canMove(r.status as ListingStatus, 'SUBMITTED')) throw conflict('ILLEGAL_TRANSITION', `Cannot submit a ${r.status} listing`);
    const u = await this.prisma.passportListingVersion.update({ where: { id }, data: { status: 'SUBMITTED', submittedBy: actor, submittedAt: new Date() } });
    await this.log(id, 'SUBMITTED', actor);
    return this.view(u);
  }

  /** The provider's explicit consent to publish THIS version under the current terms. Recorded per version: any edit clears it. */
  async consent(orgId: string, actor: string, id: string, b: { termsVersion: string; agree: boolean }) {
    const r = await this.own(orgId, id);
    if (b.agree !== true) throw badRequest('CONSENT_REQUIRED', 'agree must be true; consent is never implied');
    if (b.termsVersion !== CURRENT_TERMS_VERSION) throw conflict('TERMS_OUTDATED', 'Accept the current terms version', { current: CURRENT_TERMS_VERSION });
    if (!['SUBMITTED', 'APPROVED'].includes(r.status)) throw conflict('ILLEGAL_TRANSITION', 'Submit the listing before consenting');
    const u = await this.prisma.passportListingVersion.update({ where: { id }, data: { consentBy: actor, consentAt: new Date(), termsVersion: b.termsVersion } });
    await this.log(id, 'CONSENT_RECORDED', actor, { termsVersion: b.termsVersion });
    return this.view(u);
  }

  /** Reviewer approval (Kiorly operations). The approver cannot be the submitter. */
  async approve(id: string, approver: string, note?: string) {
    const r = await this.prisma.passportListingVersion.findUnique({ where: { id } });
    if (!r) throw notFound('LISTING_NOT_FOUND', 'Listing not found');
    if (r.status !== 'SUBMITTED') throw conflict('ILLEGAL_TRANSITION', `Cannot approve a ${r.status} listing`);
    if (r.submittedBy === approver) throw conflict('SELF_APPROVAL', 'The approver must be a different person than the submitter');
    const u = await this.prisma.passportListingVersion.update({ where: { id }, data: { status: 'APPROVED', approvedBy: approver, approvedAt: new Date() } });
    await this.log(id, 'APPROVED', approver, { note: note ?? null });
    return this.view(u);
  }
  async reject(id: string, reviewer: string, reason: string) {
    const r = await this.prisma.passportListingVersion.findUnique({ where: { id } });
    if (!r) throw notFound('LISTING_NOT_FOUND', 'Listing not found');
    if (r.status !== 'SUBMITTED') throw conflict('ILLEGAL_TRANSITION', `Cannot reject a ${r.status} listing`);
    const u = await this.prisma.passportListingVersion.update({ where: { id }, data: { status: 'DRAFT', consentAt: null, consentBy: null } });
    await this.log(id, 'REJECTED', reviewer, { reason });
    return this.view(u);
  }
  async setRubric(id: string, approver: string, rubric: Omit<AlternateRubric, 'approvedBy' | 'approvedAt'>) {
    const full: AlternateRubric = { ...rubric, approvedBy: approver, approvedAt: new Date().toISOString() };
    if (!rubricUsable(full)) throw badRequest('RUBRIC_NOT_ALLOWED', 'Verification and policies cannot be marked not applicable');
    const r = await this.prisma.passportListingVersion.update({ where: { id }, data: { alternateRubric: full as never } }).catch(() => null);
    if (!r) throw notFound('LISTING_NOT_FOUND', 'Listing not found');
    await this.log(id, 'ALTERNATE_RUBRIC_APPROVED', approver, { rubric: full.id, notApplicable: full.notApplicable });
    return this.view(r);
  }
  async setSafetyHold(subjectKind: string, subjectRef: string, actor: string, reason: string) {
    this.checkSubject(subjectKind, subjectRef);
    return this.prisma.passportSafetyHold.create({ data: { subjectKind, subjectRef, reason, createdBy: actor } });
  }
  async releaseSafetyHold(id: string, actor: string) {
    const h = await this.prisma.passportSafetyHold.update({ where: { id }, data: { releasedAt: new Date(), releasedBy: actor } }).catch(() => null);
    if (!h) throw notFound('HOLD_NOT_FOUND', 'Hold not found');
    return h;
  }

  /** Publish an APPROVED, consented version. Hard gates are re-evaluated against live facts here; a listing is never published "because the score is 100". */
  async publish(orgId: string, actor: string, id: string) {
    const r = await this.own(orgId, id);
    if (r.status !== 'APPROVED') throw conflict('ILLEGAL_TRANSITION', `Cannot publish a ${r.status} listing`);
    const v = await this.view(r);
    if (!v.readiness.canPublish) throw conflict('PUBLISH_BLOCKED', 'A hard gate or the minimum score is not met', { blockedBy: v.readiness.blockedBy, score: v.readiness.score, gates: v.readiness.gates });
    const u = await this.prisma.$transaction(async (tx) => {
      await tx.passportListingVersion.updateMany({ where: { subjectKind: r.subjectKind, subjectRef: r.subjectRef, status: { in: ['PUBLISHED', 'PAUSED'] }, id: { not: id } }, data: { status: 'UNPUBLISHED' } });
      return tx.passportListingVersion.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date(), score: v.readiness.score, readiness: v.readiness as never } });
    });
    await this.log(id, 'PUBLISHED', actor, { score: v.readiness.score, formula: v.readiness.formulaVersion });
    return this.view(u);
  }
  private async moveLive(orgId: string, actor: string, id: string, to: ListingStatus, action: string) {
    const r = await this.own(orgId, id);
    if (!canMove(r.status as ListingStatus, to)) throw conflict('ILLEGAL_TRANSITION', `Cannot move a ${r.status} listing to ${to}`);
    const u = await this.prisma.passportListingVersion.update({ where: { id }, data: { status: to } });
    await this.log(id, action, actor);
    return this.view(u);
  }
  pause(orgId: string, actor: string, id: string) { return this.moveLive(orgId, actor, id, 'PAUSED', 'PAUSED'); }
  resume(orgId: string, actor: string, id: string) { return this.moveLive(orgId, actor, id, 'PUBLISHED', 'RESUMED'); }
  unpublish(orgId: string, actor: string, id: string) { return this.moveLive(orgId, actor, id, 'UNPUBLISHED', 'UNPUBLISHED'); }

  /** The listing state that governs NEW marketplace bookings for an organisation (any published subject keeps it open; all paused or none published closes it). */
  async stateFor(orgId: string): Promise<'PUBLISHED' | 'PAUSED' | 'UNPUBLISHED' | 'NONE'> {
    const rows = await this.prisma.passportListingVersion.findMany({ where: { orgId, subjectKind: 'PROVIDER' }, orderBy: { version: 'desc' }, take: 20 });
    if (!rows.length) return 'NONE';
    if (rows.some((r) => r.status === 'PUBLISHED')) return 'PUBLISHED';
    if (rows.some((r) => r.status === 'PAUSED')) return 'PAUSED';
    return 'UNPUBLISHED';
  }

  /** Public read: PUBLISHED only, hard gates re-checked live (a lapsed verification or a safety hold hides it at once), allow-listed projection only. */
  async publicGet(kind: string, ref: string) {
    this.checkSubject(kind, ref);
    const r = await this.prisma.passportListingVersion.findFirst({ where: { subjectKind: kind, subjectRef: ref, status: 'PUBLISHED' } });
    if (!r) throw notFound('LISTING_NOT_FOUND', 'Listing not found'); // draft, paused, unpublished and unknown are the same 404
    const v = await this.view(r);
    if (!Object.values(v.readiness.gates).every(Boolean)) throw notFound('LISTING_NOT_FOUND', 'Listing not found');
    return { subjectKind: r.subjectKind, subjectRef: r.subjectRef, ...publicProjection(asFields(r.fields), { sponsored: r.sponsored }), score: v.readiness.score, formulaVersion: v.readiness.formulaVersion };
  }
}
