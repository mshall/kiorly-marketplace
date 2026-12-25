import { Injectable } from '@nestjs/common';
import { badRequest } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { ConsentRevokedScopeAnswer, ConsentRevokedScopeInput, ConsentScopePort } from '@kiorly/platform/common/ports/consent-scope.port';

/** The closed scope list of `consent.revoked-scope.v1` (the same set as the RecordShareConsent scopes). */
export const CONSENT_SCOPES = ['VISIT_SUMMARY', 'PRESCRIPTIONS', 'LAB_RESULTS', 'SHARE_WITH_OTHER_CLINICS'] as const;
export const CONSENT_SCOPE_SUBS_MAX = 10;
const bad = (m: string) => badRequest('CONSENT_SCOPE_INVALID_REQUEST', m);

/**
 * The MARKETPLACE side of SVC.consentScope (contract `consent.revoked-scope.v1`, @kiorly/contracts 2.20.0; provider handle-reads wave 5). The marketplace owns the record-sharing consent
 * (RecordShareConsent); the provider asks ONE boolean before it relays a lab result: has any of these linked accounts explicitly withdrawn this scope. The answer is the boolean and
 * `asOf`, never a count or an account (a count would tell which account revoked). More than 10 accounts is refused, never truncated (a dropped account could hide a revocation).
 * Fail closed: any error is thrown (typed 503 at the port) and the caller blocks the sharing.
 */
@Injectable()
export class ConsentScopeHandle implements ConsentScopePort {
  constructor(private readonly prisma: PrismaService) {}

  async isRevoked(input: ConsentRevokedScopeInput): Promise<ConsentRevokedScopeAnswer> {
    const i = (input ?? {}) as Partial<ConsentRevokedScopeInput>;
    if (!Array.isArray(i.subs) || i.subs.length < 1 || i.subs.length > CONSENT_SCOPE_SUBS_MAX || i.subs.some((s) => typeof s !== 'string' || s.length < 1 || s.length > 128)) throw bad('Malformed subs');
    if (typeof i.scope !== 'string' || !(CONSENT_SCOPES as readonly string[]).includes(i.scope)) throw bad('Malformed scope');
    const subs = [...new Set(i.subs)];
    const n = await this.prisma.recordShareConsent.count({ where: { sub: { in: subs }, scope: i.scope, granted: false } });
    return { revoked: n > 0, asOf: new Date().toISOString() };
  }
}
