/**
 * Optional AI moderation adapter for review comments (contracts 1.64.0, flag kiorly.review_ai_moderation, OFF by default, class AI).
 * It is a second opinion after the lexicon filter: it can only HOLD a comment for human review, never publish, edit or delete one. No vendor is wired: the
 * default binding is the no-op adapter below, and the engine asks an adapter only when the flag is ON and REVIEW_AI_MODERATION=on (both off by default). A real adapter must go through the AI gateway (PHI redaction, market routing, budget) and its own review.
 */
export const REVIEW_AI_MODERATOR = Symbol('REVIEW_AI_MODERATOR');
export interface ReviewAiModerator { check(text: string): Promise<{ hold: boolean; reason?: string }> }
export class NoopReviewAiModerator implements ReviewAiModerator { async check(): Promise<{ hold: boolean }> { return { hold: false }; } }
