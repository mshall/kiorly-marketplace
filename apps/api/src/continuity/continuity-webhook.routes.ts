import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { HandoffService } from './handoff.service';
import { RecallService } from './recall.service';

/** Depth Master 06.07 / 06.08 (contracts 1.87.0): the Clinic (or Lab) tells the continuity queue; while kiorly.continuity is OFF the event is acknowledged and ignored. */
@Injectable()
export class ContinuityWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, handoff: HandoffService, recall: RecallService) {
    registry.on(['ResultReviewed', 'RecallInstructionIssued'], async (env, ctx) => {
      if (ctx.source !== 'kiorly' && ctx.source !== 'lab') return 'IGNORED';
      if (env.type === 'RecallInstructionIssued' && ctx.source !== 'kiorly') return 'IGNORED'; // only the Clinic gives a recall approval
      try { return await (env.type === 'ResultReviewed' ? handoff.onResultReviewed(env as any) : recall.onRecallInstruction(env as any)) ?? 'IGNORED'; }
      catch (e) { if ((e as { code?: string })?.code === 'FEATURE_DISABLED') return 'IGNORED'; throw e; }
    });
  }
}
