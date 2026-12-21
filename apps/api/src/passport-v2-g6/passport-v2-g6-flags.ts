import { forbidden } from '@kiorly/platform/common/errors';
/**
 * PASSPORT V2 g6 (sections 19, 20): environment switches, same mechanism as PASSPORT_SCALE_01 ps-07. Code default OFF; the kx-test template sets them to true.
 * No registry flag is created or flipped here.
 */
export type G6Area = 'GEOGRAPHY' | 'SEARCH';
const VAR: Record<G6Area, string> = { GEOGRAPHY: 'PASSPORT_V2_GEOGRAPHY_ENABLED', SEARCH: 'PASSPORT_V2_SEARCH_READINESS_ENABLED' };
export const g6Var = (a: G6Area): string => VAR[a];
export const g6On = (a: G6Area): boolean => process.env[VAR[a]] === 'true';
export const ensureG6 = (a: G6Area): void => { if (!g6On(a)) throw forbidden('FEATURE_DISABLED', 'This Passport V2 capability is not enabled in this environment', { key: VAR[a] }); };
