import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { SINK_CONSENT_REVOKED, type ConsentRevocationSink } from '@kiorly/platform/common/ports/patient-identity-sinks';
import { RecordsService } from './records.service';

/** Record-share events (KX-11): consent-based, signed, content never logged. Also the vault's consent-revocation sink. */
@Injectable()
export class RecordsWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, records: RecordsService) {
    registry.on(['VISIT_SUMMARY_SHARED', 'PRESCRIPTION_SHARED', 'RECORD_SHARE_REVOKED'], async (env) => {
      const o = await records.onKiorlyEvent({ type: env.type, aggregateId: env.aggregateId, eventId: env.eventId, data: env.data ?? {} });
      return o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED';
    });
    // MARKETPLACE_SHARING or any RECORD_SHARE_* purpose except the radiology referrals one (that purpose is the imaging sink's)
    const sink: ConsentRevocationSink = {
      handles: (p) => p !== 'RECORD_SHARE_RADIOLOGY_REFERRALS' && (p === 'MARKETPLACE_SHARING' || p.startsWith('RECORD_SHARE_')),
      onClinicConsentRevoked: (a) => records.onClinicConsentRevoked(a.patientId, a.purpose, a.clinics),
    };
    registry.addSink(SINK_CONSENT_REVOKED, sink);
  }
}
