import { createHmac } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { forbidden } from '@kiorly/platform/common/errors';
import { passportScaleOn, passportScaleVar, type PassportScaleArea } from './passport-scale-flags';

export const ensureOn = (a: PassportScaleArea): void => {
  if (!passportScaleOn(a)) throw forbidden('FEATURE_DISABLED', 'This Passport scale capability is not enabled in this environment', { key: passportScaleVar(a) });
};

/** Analytics pseudonym: HMAC under a key derived from, but never equal to, the field key that protects clinical data. */
const analyticsKey = (): Buffer => createHmac('sha256', Buffer.from(cfg().fieldKey, 'base64')).update('passport-scale:analytics:v1').digest();
export const pseudonym = (kind: string, id: string): string => createHmac('sha256', analyticsKey()).update(`${kind}:${id}`).digest('hex').slice(0, 32);

export const auditPs = (prisma: PrismaService, actor: string, action: string, resource: string, resourceId: string | null, metadata: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { actor, action: `passport_scale.${action}`, resource, resourceId, metadata: metadata as never } });
