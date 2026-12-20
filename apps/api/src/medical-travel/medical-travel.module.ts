import { Module } from '@nestjs/common';
import { SurgicalCareModule } from '../surgical-care/surgical-care-public';
import { RecordsModule } from '../records/records-public';
import { AgencyApiKeyGuard, AgencyApiKeys } from './api-keys';
import { CoordinationService } from './coordination.service';
import { TravelDocumentsService } from './documents.service';
import { AgencyApiController, AgencyExtrasController, CoordinationAgencyController, CoordinationPeopleController, CoordinationProviderController, HospitalWorkspaceController, TravelPatientExtrasController } from './extras.controller';
import { TravelExtrasService } from './extras.service';
import { AgencyService } from './agency.service';
import { DiscoveryService } from './discovery.service';
import { InquiryService } from './inquiry.service';
import { AgencyWorkspaceController, MedicalTravelMarketController, MedicalTravelPartnerController, SurgicalDiscoveryController } from './medical-travel.controller';
import { AgencyGuard } from './medical-travel.policy';
import { OperationsService } from './operations.service';
import { PackageService } from './package.service';
import { MedicalTravelReadService } from './read.service';
import { RouteService } from './route.service';
import { MedicalTravelZoneReads } from './medical-travel-zone-reads';

@Module({
  imports: [SurgicalCareModule, RecordsModule],
  controllers: [SurgicalDiscoveryController, MedicalTravelMarketController, MedicalTravelPartnerController, AgencyWorkspaceController, HospitalWorkspaceController, TravelPatientExtrasController, AgencyExtrasController, AgencyApiController, CoordinationAgencyController, CoordinationPeopleController, CoordinationProviderController],
  providers: [MedicalTravelZoneReads, AgencyGuard, AgencyService, DiscoveryService, InquiryService, OperationsService, PackageService, MedicalTravelReadService, RouteService, TravelExtrasService, TravelDocumentsService, AgencyApiKeys, AgencyApiKeyGuard, CoordinationService],
  exports: [MedicalTravelReadService],
})
export class MedicalTravelModule {}
