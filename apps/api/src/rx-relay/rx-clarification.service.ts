import { Inject, Injectable, Logger } from '@nestjs/common';
import { clarificationRelayEnabled } from '@kiorly/platform/common/erx-flags';
import { CLINIC_LINK,  type ClinicLinkPort } from '@kiorly/platform/common/clinic-link';
import { clarificationRequestData, parseClarificationRequest } from './rx-clarification.core';
import { RxRelayService } from './rx-relay.service';

/**
 * Depth Master 06.06: Pharmacy to Clinic. A pharmacy that holds (or was chosen for) a prescription asks its prescriber to clarify it. The relay checks that the
 * authenticated pharmacy IS bound to that prescription (an explicit choice, an acknowledged hand-off or an order built from it), rewrites `pharmacyRef` to that
 * registration, and forwards the closed contract data to the issuing Clinic's signed events endpoint. The way back (the Clinic's answer) travels the existing
 * relay path (RELAY_EVENT_TYPES). OFF unless ERX_CLARIFICATION_RELAY is set. The pharmacy never changes or fills the prescription on its own.
 */
@Injectable()
export class RxClarificationService {
  private readonly log = new Logger('rx-clarification');
  constructor(private readonly relay: RxRelayService, @Inject(CLINIC_LINK) private readonly clinic: ClinicLinkPort) {}

  async onPharmacyRequest(env: { eventId?: unknown; data?: unknown }, registrationId: string | null): Promise<'APPLIED' | 'IGNORED'> {
    if (!clarificationRelayEnabled() || !registrationId) return 'IGNORED';
    const p = parseClarificationRequest(env.data, registrationId);
    if (!p.ok) { this.log.warn(`clarification not relayed: ${p.code}`); return 'IGNORED'; }
    if (!(await this.relay.isBound(p.req.clinicId, p.req.encounterId, registrationId))) { this.log.warn('clarification not relayed: pharmacy not bound to the prescription'); return 'IGNORED'; }
    const eventId = typeof env.eventId === 'string' && env.eventId ? env.eventId : `clr_${p.req.clarificationId}`;
    await this.clinic.request({ method: 'POST', path: '/erx/events', clinicId: p.req.clinicId, body: { type: 'PrescriptionClarificationRequested', eventId, data: clarificationRequestData(p.req) } }); // a failure throws: the pharmacy's webhook retries
    return 'APPLIED';
  }
}
