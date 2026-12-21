import { createHmac } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { forbidden } from '@kiorly/platform/common/errors';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { isAssignmentEffective } from '@kiorly/platform/common/assignment-scoped-query';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { g7On, g7Var, type G7Area } from './passport-v2-g7-flags';

export const ensureG7 = (a: G7Area): void => {
  if (!g7On(a)) throw forbidden('FEATURE_DISABLED', 'This Passport V2 capability is not enabled in this environment', { key: g7Var(a) });
};
const key = (): Buffer => createHmac('sha256', Buffer.from(cfg().fieldKey, 'base64')).update('passport-v2-g7:acquisition:v1').digest();
/** Pseudonym under a key derived from, but never equal to, the clinical field key. */
export const pseudo = (kind: string, id: string): string => createHmac('sha256', key()).update(`${kind}:${id}`).digest('hex').slice(0, 32);
export const auditG7 = (prisma: PrismaService, actor: string, action: string, resource: string, resourceId: string | null, metadata: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { actor, action: `passport_v2.${action}`, resource, resourceId, metadata: metadata as never } });

/** Effective seats of the signed session, server derived. */
export const seatsOf = (u: AuthUser, now = new Date()) => (u.assignments ?? []).map((a) => ({
  id: a.id, role: a.role, effective: isAssignmentEffective(a, now),
  branches: a.branches && a.branches.length ? [...a.branches] : null, organizations: a.organizations && a.organizations.length ? [...a.organizations] : null,
}));
export const actorOf = (u: AuthUser) => {
  const seats = seatsOf(u).filter((s) => s.effective);
  const union = (k: 'branches' | 'organizations') => (seats.some((s) => !s[k]) ? null : [...new Set(seats.flatMap((s) => s[k] ?? []))]);
  const markets = (u.assignments ?? []).filter((a) => isAssignmentEffective(a)).flatMap((a) => (a.countries ?? []).filter((c) => c !== '*'));
  const wildcard = (u.assignments ?? []).some((a) => isAssignmentEffective(a) && (a.countries ?? []).includes('*'));
  return { sub: u.sub, roles: u.roles, branches: union('branches'), organizations: union('organizations'), markets: wildcard || !markets.length ? null : markets };
};
