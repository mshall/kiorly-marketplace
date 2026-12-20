import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { clarificationRelayEnabled } from '@kiorly/platform/common/erx-flags';
import { RecordsService } from '../records/records-public';
import { RxClarificationService } from './rx-clarification.service';
import { RxRelayService } from './rx-relay.service';

/** eRx relay routes: forwarded to the pharmacy a prescription is bound to (an explicit choice); with none bound it is recorded and parked, never broadcast. */
@Injectable()
export class RxRelayWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, rxRelay: RxRelayService, records: RecordsService, rxClarify: RxClarificationService) {
    registry.on('PrescriptionIssued', async (env) => {
      const r = await rxRelay.onClinicEvent(env as any);
      return r.status === 'ROUTED' ? 'APPLIED' : 'IGNORED';
    });
    // contracts 1.16.0 (eRx P2-4): the issuing Clinic withdrew the prescription; the vault copy is marked and every token dies. Always applies.
    registry.on(['PrescriptionCancelled', 'PrescriptionSuperseded'], async (env) => {
      const o = await records.onRxLifecycle(env.type as any, env.data ?? {});
      await rxRelay.onClinicEvent(env as any); // the same fact, forwarded to the bound pharmacy (vault effect and relay are independent; either is idempotent on the event id)
      return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
    });
    registry.on('PrescriptionClarificationRequested', (env, ctx) => { // Depth Master 06.06: only a signed PHARMACY may ask; relayed to the issuing Clinic (ERX_CLARIFICATION_RELAY, default OFF)
      if (ctx.source !== 'pharmacy') return 'IGNORED';
      return rxClarify.onPharmacyRequest(env as { eventId?: unknown; data?: unknown }, ctx.registrationId);
    });
    registry.on('PrescriptionClarificationAnswered', async (env, ctx) => { // Depth Master 06.06: only the signed Clinic may answer; forwarded to the bound pharmacy through the normal relay path
      if (ctx.source !== 'kiorly' || !clarificationRelayEnabled()) return 'IGNORED';
      const r = await rxRelay.onClinicEvent(env as any);
      return r.status === 'ROUTED' ? 'APPLIED' : 'IGNORED';
    });
  }
}
