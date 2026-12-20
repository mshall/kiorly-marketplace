import { CanActivate, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { forbidden } from '@kiorly/platform/common/errors';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { Environment } from './visibility-core';

/**
 * PASSPORT V3 g3 environment switch. Same pattern as the V2 groups: an environment switch, code default OFF, set to true by the kx-test env template.
 * It is deliberately NOT a registry flag and never bypasses a launch-locked, MFA-gated flag.
 */
export const PASSPORT_V3_APP_CONTROL_VAR = 'PASSPORT_V3_APP_CONTROL_ENABLED';
export const appControlOn = (): boolean => process.env[PASSPORT_V3_APP_CONTROL_VAR] === 'true';
@Injectable()
export class PassportV3G3Guard implements CanActivate {
  canActivate(): boolean {
    if (!appControlOn()) throw forbidden('FEATURE_DISABLED', 'Passport V3 app control is not enabled in this environment', { key: PASSPORT_V3_APP_CONTROL_VAR });
    return true;
  }
}
export const siteEnv = (): Environment => {
  const e = (process.env.SITE_ENVIRONMENT ?? 'local').toLowerCase();
  return e === 'test' || e === 'pilot' || e === 'prod' ? e : e === 'production' ? 'prod' : 'local';
};
/** Preview with a synthetic population and TEST fixtures is allowed only outside pilot and production. */
export const fixturesAllowed = (): boolean => ['local', 'test'].includes(siteEnv());
const key = (): Buffer => createHmac('sha256', Buffer.from(cfg().fieldKey, 'base64')).update('passport-v3-g3:cohort:v1').digest();
/** Pseudonymous cohort key: stable for the same account on every device and across restarts, not reversible, not the account id. */
export const cohortKeyOf = (sub: string): string => createHmac('sha256', key()).update(`COHORT:${sub}`).digest('hex').slice(0, 32);
export const accountKeyOf = (sub: string): string => createHmac('sha256', key()).update(`ACCOUNT:${sub}`).digest('hex').slice(0, 32);
export const auditV3 = (db: Pick<PrismaService, 'passportV3Audit'>, domain: 'CONFIG' | 'PARTICIPATION', subjectKind: string, subjectId: string, action: string, actor: string, detail?: Record<string, unknown>) =>
  db.passportV3Audit.create({ data: { domain, subjectKind, subjectId, action, actor, detail: (detail ?? undefined) as never } });
