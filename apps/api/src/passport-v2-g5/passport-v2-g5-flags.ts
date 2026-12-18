/**
 * PASSPORT_V2 g5 environment switches. Same mechanism as ps-07 (env/kx-test.env.template): code default OFF unless explicitly "true"; the TEST template turns them on. No registry
 * flag is created or flipped, and the launch-locked, MFA-gated registry flags are never bypassed: these routes add no marketplace exposure of their own.
 */
export type V2g5Area = 'REFERRALS' | 'RESOURCES' | 'JOURNEY' | 'SHADOW';
const VAR: Record<V2g5Area, string> = {
  REFERRALS: 'PASSPORT_V2_G5_REFERRALS_ENABLED', RESOURCES: 'PASSPORT_V2_G5_RESOURCES_ENABLED', JOURNEY: 'PASSPORT_V2_G5_JOURNEY_ENABLED', SHADOW: 'PASSPORT_V2_G5_SHADOW_ENABLED',
};
export const v2g5Var = (a: V2g5Area): string => VAR[a];
export const v2g5On = (a: V2g5Area): boolean => process.env[VAR[a]] === 'true';
