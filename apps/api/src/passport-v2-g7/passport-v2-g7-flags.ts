/**
 * PASSPORT V2 g7: environment switches for sections 22 to 25. Same mechanism as passport-scale (ps-07): code default OFF unless explicitly "true"; the kx-test env template sets them for TEST.
 * No registry flag is created, flipped or gated here; launch-locked registry flags keep their control-plane MFA gate.
 */
export type G7Area = 'CONNECTIVITY' | 'OPS_CONSOLE' | 'ACQUISITION' | 'TOOLKIT';
const VAR: Record<G7Area, string> = {
  CONNECTIVITY: 'PASSPORT_V2_CONNECTIVITY_ENABLED',
  OPS_CONSOLE: 'PASSPORT_V2_OPS_CONSOLE_ENABLED',
  ACQUISITION: 'PASSPORT_V2_ACQUISITION_ENABLED',
  TOOLKIT: 'PASSPORT_V2_PROVIDER_TOOLKIT_ENABLED',
};
export const g7Var = (a: G7Area): string => VAR[a];
export const g7On = (a: G7Area): boolean => process.env[VAR[a]] === 'true';
export const g7SimulationAllowed = (): boolean => ['test', 'dev', 'local'].includes((process.env.SITE_ENVIRONMENT ?? 'local').toLowerCase());
