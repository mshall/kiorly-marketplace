import { Module } from '@nestjs/common';
import { PartnerLeadsOpsController, PartnerLeadsPublicController } from './partner-leads.controller';
import { LeadAlertsService } from './lead-alerts.service';
import { DirectSendService } from '../common/ports/direct-send.service';
import { PartnerLeadsService } from './partner-leads.service';
import { PartnerLeadsZoneReads } from './partner-leads-zone-reads';

@Module({ controllers: [PartnerLeadsPublicController, PartnerLeadsOpsController], providers: [DirectSendService, PartnerLeadsZoneReads, PartnerLeadsService, LeadAlertsService], exports: [PartnerLeadsService, LeadAlertsService] })
export class PartnerLeadsModule {}
