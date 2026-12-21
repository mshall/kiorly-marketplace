import { Injectable } from '@nestjs/common';
import { badRequest, conflict } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  CHANNELS, MARKETPLACE_TERMS_VERSION, decideActivation, planPrefill, standing, type Channel, type CommunicationChoices, type Standing,
} from './activation-core';

const asComms = (v: unknown): CommunicationChoices | null => {
  const o = v as { transactional?: unknown; promotional?: unknown } | null;
  return o && Array.isArray(o.transactional) && Array.isArray(o.promotional) ? { transactional: o.transactional as Channel[], promotional: o.promotional as Channel[] } : null;
};

/** Marketplace activation from an existing Passport session (PASSPORT_SCALE_01 s25): no second registration, terms and promotion are separate explicit choices. */
@Injectable()
export class PassportActivationService {
  constructor(private readonly prisma: PrismaService) {}

  async standing(sub: string): Promise<Standing> {
    const a = await this.prisma.passportMarketplaceActivation.findUnique({ where: { patientSub: sub } });
    return standing({ acceptedVersion: a?.termsVersion ?? null, declinedAt: a?.declinedAt ?? null, optedOutAt: a?.optedOutAt ?? null });
  }
  async status(sub: string) {
    const a = await this.prisma.passportMarketplaceActivation.findUnique({ where: { patientSub: sub } });
    const st = standing({ acceptedVersion: a?.termsVersion ?? null, declinedAt: a?.declinedAt ?? null, optedOutAt: a?.optedOutAt ?? null });
    return { standing: st, currentTermsVersion: MARKETPLACE_TERMS_VERSION, acceptedVersion: a?.termsVersion ?? null, communications: asComms(a?.communications), localCareUnaffected: true as const };
  }
  /**
   * What activation would ask: fields approved earlier for the Marketplace are reused, only the missing ones are requested. The caller's session is already verified (the route is
   * authenticated); the profile values come from the Passport profile the patient approved, passed in by the caller's own token claims, never from a new form.
   */
  async prefill(sub: string, profile: Record<string, { value: string; purposes: string[] } | undefined>) {
    const a = await this.prisma.passportMarketplaceActivation.findUnique({ where: { patientSub: sub } });
    const stored = (a?.profile ?? {}) as Record<string, string>;
    const merged: Record<string, { value: string; purposes: string[] } | undefined> = { ...profile };
    for (const [k, v] of Object.entries(stored)) if (!merged[k]) merged[k] = { value: v, purposes: ['MARKETPLACE'] };
    return planPrefill(merged);
  }
  async activate(sub: string, b: { termsVersion: string | null; supplied?: Record<string, string>; communications: CommunicationChoices | null; approvedProfile?: Record<string, { value: string; purposes: string[] }> }) {
    if (b.communications) for (const c of [...b.communications.transactional, ...b.communications.promotional]) if (!CHANNELS.includes(c)) throw badRequest('INVALID_CHANNEL', 'Unknown channel');
    const pre = await this.prefill(sub, b.approvedProfile ?? {});
    const d = decideActivation({ sessionVerified: true, termsVersionAccepted: b.termsVersion, supplied: b.supplied ?? {}, prefill: pre, communications: b.communications });
    if (!d.ok) throw conflict(d.code, `Activation needs: ${d.code}`, { missing: d.missing ?? [] });
    const now = new Date();
    await this.prisma.passportMarketplaceActivation.upsert({
      where: { patientSub: sub },
      create: { patientSub: sub, termsVersion: b.termsVersion, acceptedAt: now, communications: b.communications as never, profile: d.profile as never },
      update: { termsVersion: b.termsVersion, acceptedAt: now, declinedAt: null, optedOutAt: null, communications: b.communications as never, profile: d.profile as never },
    });
    return this.status(sub);
  }
  async decline(sub: string) {
    await this.prisma.passportMarketplaceActivation.upsert({ where: { patientSub: sub }, create: { patientSub: sub, declinedAt: new Date() }, update: { declinedAt: new Date() } });
    return this.status(sub);
  }
  /** Opt out later: marketplace discovery and promotion stop; local care, existing bookings and records are untouched (nothing here deletes or cancels anything). */
  async optOut(sub: string) {
    await this.prisma.passportMarketplaceActivation.upsert({ where: { patientSub: sub }, create: { patientSub: sub, optedOutAt: new Date() }, update: { optedOutAt: new Date() } });
    return this.status(sub);
  }
  async setCommunications(sub: string, c: CommunicationChoices) {
    for (const x of [...c.transactional, ...c.promotional]) if (!CHANNELS.includes(x)) throw badRequest('INVALID_CHANNEL', 'Unknown channel');
    await this.prisma.passportMarketplaceActivation.upsert({ where: { patientSub: sub }, create: { patientSub: sub, communications: c as never }, update: { communications: c as never } });
    return this.status(sub);
  }
}
