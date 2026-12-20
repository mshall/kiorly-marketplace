/**
 * Enrolment-code header of the signed partner intake. X-Kiorly-Enrolment is canonical; X-Kiorex-Enrolment is accepted on read for partners already enrolled with the old name.
 * TODO-REMOVE 2027-03-31: drop the legacy name when no partner product sends it.
 */
export const enrolmentFrom = (kiorly: string | undefined, legacy: string | undefined): string | undefined => kiorly || legacy || undefined;
