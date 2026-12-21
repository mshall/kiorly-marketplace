import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { ApiError, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
export const API_KEY_HEADER = 'x-kx-agency-key';
const SCOPE_KEY = 'kx:agency-api-scope';
export const ApiScope = (scope: 'leads:write' | 'trips:read' | 'packages:read') => SetMetadata(SCOPE_KEY, scope);

/** An agency's own integration key: random, shown once, stored hashed, scoped, expiring and revocable. It reaches that agency's data and nothing else. */
@Injectable()
export class AgencyApiKeys {
  constructor(private readonly prisma: PrismaService) {}

  async create(u: AuthUser, agencyId: string, input: { name: string; scopes: string[]; days?: number }) {
    const key = `kxa_${randomBytes(32).toString('base64url')}`;
    const row = await this.prisma.travelApiKey.create({ data: { agencyId, name: input.name, scopes: input.scopes, prefix: key.slice(0, 10), keyHash: hash(key), expiresAt: new Date(Date.now() + (input.days ?? 180) * 86_400_000), createdBy: u.sub } });
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'medical_travel.api_key_created', resource: 'TravelApiKey', resourceId: row.id, metadata: { agencyId, scopes: input.scopes } } });
    return { id: row.id, key, prefix: row.prefix, expiresAt: row.expiresAt };
  }

  async list(agencyId: string) {
    const rows = await this.prisma.travelApiKey.findMany({ where: { agencyId }, orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.map(({ keyHash: _h, ...r }) => r);
  }

  async revoke(u: AuthUser, agencyId: string, id: string) {
    const res = await this.prisma.travelApiKey.updateMany({ where: { id, agencyId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!res.count) throw notFound('API_KEY_NOT_FOUND', 'No active key with that id');
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'medical_travel.api_key_revoked', resource: 'TravelApiKey', resourceId: id, metadata: { agencyId } } });
    return { id, revoked: true };
  }
}

@Injectable()
export class AgencyApiKeyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const scope = this.reflector.get<string | undefined>(SCOPE_KEY, ctx.getHandler());
    if (!scope) throw forbidden('AGENCY_OPERATION_UNDECLARED', 'operation has no policy');
    const req = ctx.switchToHttp().getRequest();
    const key = String(req.headers?.[API_KEY_HEADER] ?? '');
    const row = key.startsWith('kxa_') ? await this.prisma.travelApiKey.findUnique({ where: { keyHash: hash(key) } }) : null;
    const agency = row && !row.revokedAt && row.expiresAt > new Date() ? await this.prisma.travelAgency.findUnique({ where: { id: row.agencyId } }) : null;
    if (!row || !agency || agency.status === 'SUSPENDED') throw new ApiError(401, 'AGENCY_KEY_INVALID', 'Unknown, expired or revoked key');
    if (!row.scopes.includes(scope)) throw forbidden('AGENCY_KEY_SCOPE', 'This key does not allow this');
    await this.prisma.travelApiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
    req.agencyId = agency.id;
    return true;
  }
}
