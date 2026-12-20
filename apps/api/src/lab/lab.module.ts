import { Global, Module } from '@nestjs/common';
import { LabClient } from './lab.client';
import { LabController } from './lab.controller';
import { LabFacilityOpsController } from './lab-facility-ops.controller';
import { LabFacilityOpsService } from './lab-facility-ops.service';
import { LabOrderRelayService } from './lab-order-relay.service';
import { LabService } from './lab.service';
import { NurseLabClient } from './nurse-lab.client';
import { NurseLabRelayService } from './nurse-lab-relay.service';
import { LabWebhookRoutes } from './lab-webhook.routes';
import { LAB_CLINIC_RELAY } from '../common/ports/lab-clinic-relay.port';
import { LabZoneReads } from './lab-zone-reads';

@Global()
@Module({ controllers: [LabController, LabFacilityOpsController], providers: [LabZoneReads, LabClient, LabFacilityOpsService, LabOrderRelayService, LabService, NurseLabClient, NurseLabRelayService, LabWebhookRoutes, { provide: LAB_CLINIC_RELAY, useExisting: LabService }], exports: [LabService, NurseLabRelayService, LabClient, LAB_CLINIC_RELAY] })
export class LabModule {}
