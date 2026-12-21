import { forbidden } from '@kiorly/platform/common/errors';
/**
 * PASSPORT V3 g2 (sections 05 and 06): environment switches, same mechanism as PASSPORT_SCALE_01 and V2 (code default OFF; the kx-test template sets them to true).
 * No registry flag is created or flipped here.
 */
export type V3G2Area = 'NAVIGATION' | 'COMING_SOON';
const VAR: Record<V3G2Area, string> = { NAVIGATION: 'PASSPORT_V3_NAVIGATION_ENABLED', COMING_SOON: 'PASSPORT_V3_COMING_SOON_ENABLED' };
export const v3g2Var = (a: V3G2Area): string => VAR[a];
export const v3g2On = (a: V3G2Area): boolean => process.env[VAR[a]] === 'true';
export const ensureV3G2 = (a: V3G2Area): void => { if (!v3g2On(a)) throw forbidden('FEATURE_DISABLED', 'This Passport V3 capability is not enabled in this environment', { key: VAR[a] }); };
