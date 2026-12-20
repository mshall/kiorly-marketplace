import { createHmac } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { forbidden } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { v3g5On, V3_G5_VAR } from './passport-v3-g5-flags';

export const ensureV3G5 = (): void => {
  if (!v3g5On()) throw forbidden('FEATURE_DISABLED', 'Patient App & Marketplace Growth measurement is not enabled in this environment', { key: V3_G5_VAR });
};
const key = (): Buffer => createHmac('sha256', Buffer.from(cfg().fieldKey, 'base64')).update('passport-v3-g5:app-growth:v1').digest();
/** Pseudonym under a key derived from, but never equal to, the clinical field key or the ps-07 analytics key. */
export const pseudoV3 = (kind: string, id: string): string => createHmac('sha256', key()).update(`${kind}:${id}`).digest('hex').slice(0, 32);
export const auditV3G5 = (prisma: PrismaService, actor: string, action: string, resource: string, resourceId: string | null, metadata: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { actor, action: `passport_v3.${action}`, resource, resourceId, metadata: metadata as never } });
