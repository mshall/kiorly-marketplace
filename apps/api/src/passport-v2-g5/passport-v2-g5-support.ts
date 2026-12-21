import { forbidden } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { v2g5On, v2g5Var, type V2g5Area } from './passport-v2-g5-flags';

export const ensureV2On = (a: V2g5Area): void => {
  if (!v2g5On(a)) throw forbidden('FEATURE_DISABLED', 'This Passport V2 capability is not enabled in this environment', { key: v2g5Var(a) });
};
export const auditV2 = (prisma: PrismaService, actor: string, action: string, resource: string, resourceId: string | null, metadata: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { actor, action: `passport_v2.${action}`, resource, resourceId, metadata: metadata as never } });
