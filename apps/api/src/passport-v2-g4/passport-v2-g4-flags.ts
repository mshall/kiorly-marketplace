import { CanActivate, Injectable } from '@nestjs/common';
import { forbidden } from '@kiorly/platform/common/errors';

/**
 * PASSPORT V2 g4 feature switch. Same pattern as KX_PASSPORT_CARE: an environment switch, ON by default for TEST, `KX_PASSPORT_V2_G4=false` answers 403 FEATURE_DISABLED on every route here.
 * It is deliberately NOT a registry flag and never bypasses a launch-locked, MFA-gated flag.
 */
export const passportV2G4On = (): boolean => (process.env.KX_PASSPORT_V2_G4 ?? 'true').trim().toLowerCase() !== 'false';
@Injectable()
export class PassportV2G4Guard implements CanActivate {
  canActivate(): boolean {
    if (!passportV2G4On()) throw forbidden('FEATURE_DISABLED', 'Passport V2 g4 is not enabled', { key: 'KX_PASSPORT_V2_G4' });
    return true;
  }
}
