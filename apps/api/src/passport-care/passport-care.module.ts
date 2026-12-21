import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportActivationService } from './activation.service';
import { PassportBookingService } from './booking.service';
import { PassportConnectionService } from './connection.service';
import { PassportListingService } from './listing.service';
import { PassportCareController, PassportCarePublicController } from './passport-care.controller';
import { PassportCareGuard } from './passport-care.guard';
import { PassportCareOpsController } from './passport-care-ops.controller';
import { PassportCarePartnerController } from './passport-care-partner.controller';
import { PassportServiceRequestService } from './service-request.service';
import { PassportTrustService } from './trust.service';

/** PASSPORT_SCALE_01 ps-05: listings (s09), unified booking (s10), cross-provider requests (s13), patient-led connection (s14), trust (s18), activation (s25). No money movement. */
@Module({
  imports: [PrismaModule, ControlPlaneModule],
  controllers: [PassportCareController, PassportCarePublicController, PassportCarePartnerController, PassportCareOpsController],
  providers: [PassportCareGuard, PassportListingService, PassportBookingService, PassportTrustService, PassportServiceRequestService, PassportConnectionService, PassportActivationService],
  exports: [PassportListingService, PassportBookingService, PassportTrustService, PassportServiceRequestService, PassportActivationService],
})
export class PassportCareModule {}
