/**
 * PASSPORT V3 g5: environment switch for section 11 (Patient App & Marketplace Growth). Same mechanism as ps-07 and V2 g7: code default OFF unless explicitly "true";
 * the kx-test env template sets it for TEST. No registry flag is created, flipped or gated here.
 */
export const V3_G5_VAR = 'PASSPORT_V3_APP_GROWTH_ENABLED';
export const v3g5On = (): boolean => process.env[V3_G5_VAR] === 'true';
