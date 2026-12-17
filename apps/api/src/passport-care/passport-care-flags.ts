/**
 * PASSPORT_SCALE_01 (ps-05) feature switch. ON by default (TEST config needs nothing); `KX_PASSPORT_CARE=false` turns every route of this module off
 * (403 FEATURE_DISABLED). It is deliberately NOT a registry flag: it never bypasses the launch-locked, MFA-gated registry flags (`kiorly.marketplace` still
 * gates the public discovery read and marketplace-origin booking; the market availability decision still applies).
 */
export const passportCareOn = (): boolean => (process.env.KX_PASSPORT_CARE ?? 'true').trim().toLowerCase() !== 'false';
