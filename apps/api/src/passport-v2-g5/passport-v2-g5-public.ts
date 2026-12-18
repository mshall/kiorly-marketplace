export { PassportV2G5Module } from './passport-v2-g5.module';
export { PassportV2ReferralService } from './referral.service';
export { PassportV2ResourceService } from './resource.service';
export { PassportV2JourneyService } from './journey.service';
export { PassportV2ShadowService } from './shadow.service';
export { v2g5On } from './passport-v2-g5-flags';
export { modeOf, MODES, MODE_TO_STATE } from './shadow-core'; // V3 g3 additive hook: the V2 operating-mode mapping is consumed by passport-v3-g3 (module visibility ceiling)
