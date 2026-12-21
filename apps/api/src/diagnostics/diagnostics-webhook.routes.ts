import { Inject, Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { LAB_CLINIC_RELAY, type LabClinicRelayPort } from '@kiorly/platform/common/ports/lab-clinic-relay.port';
import { SINK_PATIENT_MERGE, type PatientMergeSink } from '@kiorly/platform/common/ports/patient-identity-sinks';
import { LabIdentityService } from './lab-identity.service';
import { WalletService } from './wallet.service';

/** Marketplace-side lab result events (vault copies, wallet, Lab identity merge). The Lab zone is reached only through LAB_CLINIC_RELAY. */
@Injectable()
export class DiagnosticsWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, labIdentity: LabIdentityService, wallet: WalletService, @Inject(LAB_CLINIC_RELAY) labRelay: LabClinicRelayPort) {
    const mapped = (o: string) => (o === 'APPLIED' ? 'APPLIED' : o === 'UNMAPPED_PATIENT' ? 'UNKNOWN_BOOKING' : 'IGNORED');
    registry.on('LabStructuredResultsShared', async (env, ctx) => { // contracts 1.17.0: the only lab event with values; stored encrypted in the vault under consent and the wallet flag (ADR-076)
      const data = env.data ?? {};
      const o = await labIdentity.onStructuredResults({ ...data, orderId: data.orderId ?? env.aggregateId }, ctx.registrationId ?? null);
      if (o === 'APPLIED' && data.performingLab?.labId && data.orderId) await labRelay.notePerformingLab(String(data.orderId), String(data.performingLab.labId));
      await labRelay.forwardToClinic(env.type, data, env.eventId);
      return mapped(o);
    });
    registry.on('LabReportRevoked', async (env) => { // contracts 1.17.0: withdraw every vault copy of that report version (always applies; no values or free text travel)
      const data = env.data ?? {};
      const o = await wallet.onReportRevoked(data);
      await labRelay.forwardToClinic(env.type, data, env.eventId); // the doctor's copy is withdrawn too
      return mapped(o);
    });
    registry.on('LabReportCorrected', async (env) => { // G-P0-01 / G-XP-02: a corrected version (new report id, higher version) of an order: older wallet copies stop being current; the ordering Clinic hears it (ids and version only)
      const o = await wallet.onReportCorrected(env.data ?? {});
      const f = await labRelay.forwardToClinic(env.type, env.data ?? {}, env.eventId);
      return o === 'APPLIED' || f === 'APPLIED' ? 'APPLIED' : 'IGNORED';
    });
    const labMerge: PatientMergeSink = { handles: (ctx) => ctx.source === 'lab', onMerged: (env, ctx) => labIdentity.onMerged(env as any, ctx.registrationId ?? null) }; // a Lab merge: recorded for survivor resolution (G-P1-07, flag OFF)
    registry.addSink(SINK_PATIENT_MERGE, labMerge);
  }
}
