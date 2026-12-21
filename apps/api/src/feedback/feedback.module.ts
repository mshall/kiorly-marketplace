import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { NoopReviewAiModerator, REVIEW_AI_MODERATOR } from './ai-moderation';
import { FeedbackAdminController, FeedbackController, FeedbackProviderController } from './feedback.controller';
import { FeedbackService } from './feedback.service';

/** Patient feedback engine (contracts 1.64.0). The AI moderation adapter is a no-op unless a reviewed adapter is bound (flag kiorly.review_ai_moderation, OFF). */
@Global()
@Module({
  controllers: [FeedbackController, FeedbackAdminController, FeedbackProviderController],
  providers: [{ provide: SVC.feedback, useExisting: FeedbackService }, FeedbackService, { provide: REVIEW_AI_MODERATOR, useClass: NoopReviewAiModerator }],
  exports: [SVC.feedback, FeedbackService],
})
export class FeedbackModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    feedback: FeedbackService;
  }
}
