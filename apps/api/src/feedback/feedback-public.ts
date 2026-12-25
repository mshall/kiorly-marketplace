export { FeedbackModule } from './feedback.module';
export { FeedbackService, aggregate, authorLabelOf } from './feedback.service';
export { filterComment, buildLexicon, SEED_LEXICON } from './review-filter';
export { DEFAULT_CONFIG, DEFAULT_SETTINGS, PROVIDER_TYPES } from './feedback-config';
export type { ProviderType } from './feedback-config';
export type { ReviewGuard, ServiceKind } from './feedback.service';
export { ReviewsPublicHandle, REVIEWS_PUBLIC_LIMIT } from './owner-reads/reviews-public-public';
