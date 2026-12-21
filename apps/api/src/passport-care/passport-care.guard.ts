import { CanActivate, Injectable } from '@nestjs/common';
import { forbidden } from '@kiorly/platform/common/errors';
import { passportCareOn } from './passport-care-flags';

/** KX_PASSPORT_CARE=false turns every route of this module off (default ON). */
@Injectable()
export class PassportCareGuard implements CanActivate {
  canActivate(): boolean {
    if (!passportCareOn()) throw forbidden('FEATURE_DISABLED', 'Passport care is not enabled', { key: 'KX_PASSPORT_CARE' });
    return true;
  }
}
