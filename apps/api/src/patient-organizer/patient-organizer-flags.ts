/** V7-B: environment switch. Same mechanism as PASSPORT_V3_*: code default OFF unless "true"; the TEST env template sets it. No registry flag is created, flipped or gated here. */
export const ORGANIZER_VAR = 'PATIENT_ORGANIZER_ENABLED';
export const organizerOn = (): boolean => process.env[ORGANIZER_VAR] === 'true';
