import { Body, Controller, HttpCode, Post, Req, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { ApiExcludeController } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { verifyKiorlyRequest } from '@kiorly/contracts';
import { createHash } from 'node:crypto';
import { Public } from '@kiorly/platform/common/auth';
import { ApiError } from '@kiorly/platform/common/errors';
import { PartnerRegistry } from '@kiorly/platform/partners/partners-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { consentIntrospectEnabled, decideIntrospect, sha256Hex } from './rx-consent.core';

class IntrospectBody {
  @IsString() @MinLength(4) @MaxLength(500) token!: string;
  @IsString() @MinLength(1) @MaxLength(200) patientRef!: string;
  @IsOptional() @IsString() @MaxLength(200) clinicId?: string;
}
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim();

/**
 * Pharmacy to Kiorly: "does the consent behind this PrescriptionIssued still hold?" Signed like every pharmacy partner request (the registered client key, the registration's webhook secret,
 * one-time nonce). OFF (404) unless ERX_CONSENT_INTROSPECT is on. Only the asking pharmacy's own relayed deliveries are consulted.
 */
@ApiExcludeController()
@Controller('partner/erx/consent')
export class RxConsentController {
  constructor(private readonly prisma: PrismaService, private readonly partners: PartnerRegistry, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  @Public() @Post('introspect') @HttpCode(200)
  async introspect(@Req() req: { originalUrl: string; method: string; rawBody?: Buffer; headers: Record<string, string | string[] | undefined> }, @Body() b: IntrospectBody) {
    if (!consentIntrospectEnabled()) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    const unauth = () => new ApiError(401, 'PARTNER_UNAUTHORIZED', 'Request could not be authenticated');
    const clientKey = one(req.headers['x-kiorly-client-key']);
    if (!clientKey || clientKey.length > 200 || !req.headers['x-kiorly-signature']) throw unauth();
    const a = await this.partners.webhookAuth('PHARMACY', clientKey);
    if (!a || !a.registrationId) throw unauth(); // an env-default credential is no registered pharmacy: nothing relayed to it
    const ok = verifyKiorlyRequest({ headers: req.headers, method: req.method, path: req.originalUrl.split('?')[0]!, body: req.rawBody ?? Buffer.alloc(0), secret: a.secret }).ok;
    if (!ok) throw unauth();
    const nonce = createHash('sha256').update(`erx-consent|${clientKey}|${one(req.headers['x-kiorly-nonce'])}`).digest('hex');
    try { await this.prisma.partnerIntakeNonce.create({ data: { id: nonce } }); } catch { throw unauth(); } // replay

    const tokenSha = sha256Hex(b.token);
    const row = await this.prisma.rxRelayDelivery.findFirst({
      where: { registrationId: a.registrationId, type: 'PrescriptionIssued', consentTokenSha256: tokenSha, ...(b.clinicId ? { clinicId: b.clinicId } : {}) },
      orderBy: { seq: 'desc' }, select: { clinicId: true, patientRefSha256: true },
    });
    let consentGranted: boolean | null = null;
    if (row) {
      const link = await this.providerOwned.kiorlyPatientLink.findFirst({ where: { kiorlyPatientId: b.patientRef, clinicId: row.clinicId, status: 'LINKED' }, select: { sub: true } });
      if (link) consentGranted = (await this.prisma.recordShareConsent.findUnique({ where: { sub_scope: { sub: link.sub, scope: 'PRESCRIPTIONS' } }, select: { granted: true } }))?.granted ?? null;
    }
    return decideIntrospect({ relayed: row ? { patientRefSha256: row.patientRefSha256 } : null, presentedPatientRefSha256: sha256Hex(b.patientRef), consentGranted });
  }
}
