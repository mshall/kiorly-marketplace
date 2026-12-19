export { FeedbackModule } from './feedback.module';
export { FeedbackService, aggregate, authorLabelOf } from './feedback.service';
export { FEEDBACK_SOURCES, type FeedbackSource } from '../common/feedback-sources';
export { filterComment, buildLexicon, SEED_LEXICON } from './review-filter';
export { DEFAULT_CONFIG, DEFAULT_SETTINGS, PROVIDER_TYPES } from './feedback-config';
export type { ProviderType } from './feedback-config';
export type { ReviewGuard, ServiceKind } from './feedback.service';
