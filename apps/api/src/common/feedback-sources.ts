/**
 * Review.source values written by the patient-feedback engine: a Kiorly booking, a vertical order, or a product invitation.
 * Shared kernel so the feedback module and the provider-site adapters that read the same verified reviews use one list.
 */
export const FEEDBACK_SOURCES = ['KIOREX_BOOKING', 'KIOREX_ORDER', 'PRODUCT_INVITATION'] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];
