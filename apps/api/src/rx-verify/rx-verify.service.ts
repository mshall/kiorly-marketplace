import { Inject, Injectable, Optional } from '@nestjs/common';
import { ApiError } from '@kiorly/platform/common/errors';
import { decryptField } from '@kiorly/platform/common/crypto';
import { ipHashOf } from '@kiorly/platform/common/privacy-hash';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { parseRxToken, rxTokenValid, RX_AUDIENCE_ANY, RxVerifyLimiter } from '../records/records-public';
import { lifecycleOf, NOT_FOUND_BODY, professionalGate, professionalResult, publicResult, type ProfessionalResult, type PublicResult, type VerifyFacts } from './rx-verify.core';

/** Entitlement ledger port (WP5 owns the ledger). Until it is wired the verdicts that need it stay UNKNOWN. */
export const ENTITLEMENT_PORT = 'RX_VERIFY_ENTITLEMENT_PORT';
export const POLICY_PORT = 'RX_VERIFY_POLICY_PORT';
export interface EntitlementPort { get(recordId: string): Promise<VerifyFacts['entitlement']> }
/** Policy port (WP7 decidePolicy lives in the workspace engines package, not importable here). The default answer is "no policy" = deny (scenario 35). */
export interface PolicyPort { decide(i: { country: string; action: 'verify' | 'dispense' }): Promise<VerifyFacts['policy']> }

export type VerifyOutcome<T> = { found: true; body: T } | { found: false; body: typeof NOT_FOUND_BODY };

@Injectable()
export class RxVerifyService {
  constructor(private readonly prisma: PrismaService, private readonly limiter: RxVerifyLimiter, @Optional() @Inject(ENTITLEMENT_PORT) private readonly entitlements?: EntitlementPort, @Optional() @Inject(POLICY_PORT) private readonly policy?: PolicyPort) {}

  /** Loads the record behind a token. `null` for everything that is not validly signed; the lookup (and the rate limit) happen either way so timing and status stay uniform. */
  private async resolve(token: string, ip: string | undefined, pharmacyId: string | undefined, now: Date) {
    const ipHash = ipHashOf(ip);
    const p = parseRxToken(token);
    await this.limiter.admit(ipHash, p ? (p.v === 2 ? p.claims.recordId : p.recordId) : null);
    const id = p ? (p.v === 2 ? p.claims.recordId : p.recordId) : 'kx_rec_none';
    const r = await this.prisma.sharedRecord.findUnique({ where: { id } });
    let ok = false;
    if (p && r && r.kind === 'PRESCRIPTION' && rxTokenValid(p, r.signedAt ?? r.createdAt)) {
      if (p.v === 2) ok = p.claims.audience === RX_AUDIENCE_ANY || (!!pharmacyId && pharmacyId === p.claims.audience);
      // kxrx1 legacy tokens are not accepted by the new gateway: they carry no purpose or audience binding
    }
    if (!ok || !r || !p) { await this.limiter.failed(ipHash).catch(() => undefined); await this.audit('uniform_not_found', null, 'PUBLIC', ipHash); return null; }
    const tokenExpired = p.v === 2 && now.getTime() >= p.claims.expiresAtMs;
    const revokedToken = p.v === 2 && p.claims.issuedAtMs <= (r.rxTokensRevokedAt?.getTime() ?? 0);
    return { r, p, ipHash, tokenExpired, revokedToken };
  }

  private content(payloadEnc: string | null): Record<string, any> | undefined { try { return payloadEnc ? JSON.parse(decryptField(payloadEnc)) : undefined; } catch { return undefined; } }
  private validUntilMs(signedAt: Date, c: Record<string, any> | undefined): number | null {
    const v = c?.validUntil ? Date.parse(String(c.validUntil)) : NaN;
    if (Number.isFinite(v)) return v;
    const d = Number(c?.validityDays);
    return Number.isFinite(d) && d > 0 ? signedAt.getTime() + d * 86_400_000 : null;
  }
  private async audit(outcome: string, resourceId: string | null, level: string, ipHash: string, actor = 'public') {
    // PHI-free access log + abuse metric source (outcome class, level, keyed daily IP hash). No token, no patient, no drug data.
    await this.prisma.auditLog.create({ data: { actor, action: 'rx.verify.v2', resource: 'SharedRecord', resourceId, metadata: { outcome, level, ipHash } } }).catch(() => undefined);
  }

  private async facts(r: NonNullable<Awaited<ReturnType<RxVerifyService['resolve']>>>, now: Date): Promise<{ f: VerifyFacts; c: Record<string, any> | undefined; signedAt: Date; vu: number | null }> {
    const signedAt = r.r.signedAt ?? r.r.createdAt;
    const c = this.content(r.r.payloadEnc);
    const vu = this.validUntilMs(signedAt, c);
    const expired = r.tokenExpired || (vu !== null && now.getTime() >= vu);
    let lifecycle = lifecycleOf(r.r, expired);
    if (r.revokedToken && lifecycle === 'ACTIVE') lifecycle = 'REVOKED'; // the patient or issuer killed this QR
    const t = c?.trust as Record<string, unknown> | undefined; // RxV2TrustEnvelope-style evidence, only when the issuer stored it
    const country = typeof c?.country === 'string' ? c.country : '';
    const [entitlement, policy] = await Promise.all([this.entitlements?.get(r.r.id).catch(() => undefined), country ? this.policy?.decide({ country, action: 'dispense' }).catch(() => undefined) : undefined]);
    return { c, signedAt, vu, f: { authentic: true, lifecycle, integrityVerified: t?.integrityVerified as boolean | undefined, certificateValidAtSigning: t?.certificateValidAtSigning as boolean | undefined, timestampVerified: t?.timestampVerified as boolean | undefined, entitlement, policy: policy ?? null } };
  }

  async verifyPublic(token: string, ctx: { ip?: string; pharmacyId?: string }, now = new Date()): Promise<VerifyOutcome<PublicResult>> {
    const r = await this.resolve(token, ctx.ip, ctx.pharmacyId, now);
    if (!r) return { found: false, body: NOT_FOUND_BODY };
    const { f } = await this.facts(r, now);
    const body = publicResult(f);
    await this.audit(body.overall, r.r.id, 'PUBLIC', r.ipHash);
    return { found: true, body };
  }

  async verifyProfessional(token: string, user: { sub: string; roles: string[] }, ctx: { ip?: string; pharmacyId?: string }, now = new Date()): Promise<VerifyOutcome<ProfessionalResult>> {
    const r = await this.resolve(token, ctx.ip, ctx.pharmacyId, now);
    if (!r) return { found: false, body: NOT_FOUND_BODY };
    const consent = r.r.sub ? await this.prisma.recordShareConsent.findUnique({ where: { sub_scope: { sub: r.r.sub, scope: 'PRESCRIPTIONS' } } }) : null;
    const gate = professionalGate(user.roles, consent?.granted === true);
    if (!gate.ok) { await this.audit(`denied:${gate.code}`, r.r.id, 'PROFESSIONAL', r.ipHash, user.sub); throw new ApiError(403, gate.code, 'Professional verification is not permitted for this caller or prescription'); }
    const { f, signedAt, vu } = await this.facts(r, now);
    const body = professionalResult(f, { clinicId: r.r.clinicId, signedAt, validUntilMs: vu });
    await this.audit(body.overall, r.r.id, 'PROFESSIONAL', r.ipHash, user.sub);
    return { found: true, body };
  }
}
