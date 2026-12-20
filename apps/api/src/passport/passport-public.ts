export { PassportModule } from './passport.module';
export { PassportService } from './passport.service';
export { guardianMayShare, kiorlyPatientRef, kiorlyPatientRef as kiorexPatientRef } from './passport-core'; // TODO-REMOVE 2027-03-31: kiorexPatientRef is the legacy alias for N-1 importers
export type { PassportPartnerAuth } from './passport-partner-auth.service';
export { PassportPartnerAuthService, type PassportPartnerReq } from './passport-partner-auth.service';
export { PassportServiceTokens, ServiceTokenError, resolveRef } from './passport-service-token'; // moved from imaging: the service-identity token client is Passport (identity), not an imaging concern
