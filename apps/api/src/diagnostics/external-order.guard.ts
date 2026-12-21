import { CONTROL_PLANE_PRODUCT_KEY_HEADER } from '@kiorly/contracts';
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ApiError } from '@kiorly/platform/common/errors';
import { safeEqual } from '@kiorly/platform/common/crypto';
import { verifyControlPlaneRequest } from '@kiorly/platform/common/hmac';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/** `LAB_INTAKE_PARTNERS=keyId:secret,keyId2:secret2` (secret never logged). Empty = nothing authenticates (fail closed). Same canonical HMAC scheme as the product key guard; nonces are single use. */
export function intakePartners(env: Record<string, string | undefined> = process.env): Map<string, string> {
  const m = new Map<string, string>();
  for (const part of (env.LAB_INTAKE_PARTNERS ?? '').split(',')) { const i = part.indexOf(':'); if (i > 0) { const k = part.slice(0, i).trim(); const s = part.slice(i + 1).trim(); if (/^[A-Za-z0-9_-]{3,64}$/.test(k) && s.length >= 16) m.set(k, s); } }
  return m;
}

@Injectable()
export class ExternalOrderGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const keyId = String(req.headers[CONTROL_PLANE_PRODUCT_KEY_HEADER.toLowerCase()] ?? '');
    if (!keyId) throw new ApiError(401, 'PARTNER_KEY_REQUIRED', 'Product key header required');
    const secret = [...intakePartners()].find(([k]) => safeEqual(k, keyId))?.[1];
    if (!secret) throw new ApiError(401, 'UNKNOWN_PARTNER_KEY', 'Unknown partner key');
    const r = verifyControlPlaneRequest({ headers: req.headers, method: req.method, path: req.originalUrl.split('?')[0], body: req.rawBody ?? Buffer.alloc(0), secret });
    if (!r.ok) throw new ApiError(401, `HMAC_${r.reason.toUpperCase()}`, 'Request signature rejected');
    const nonce = createHash('sha256').update(`lab-intake|${keyId}|${String(req.headers['x-kiorly-nonce'] ?? '')}`).digest('hex');
    try { await this.prisma.partnerIntakeNonce.create({ data: { id: nonce } }); } catch { throw new ApiError(401, 'NONCE_REUSED', 'Nonce already used'); }
    req.intakePartner = keyId;
    return true;
  }
}
