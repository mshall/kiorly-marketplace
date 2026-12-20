import { Module } from '@nestjs/common';
import { PassportCareModule } from '../passport-care/passport-care-public';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportV2JourneyService } from './journey.service';
import { PassportV2AdminController, PassportV2PartnerController, PassportV2PatientController, PassportV2PublicController } from './passport-v2-g5.controller';
import { PassportV2ReferralService } from './referral.service';
import { PassportV2ResourceService } from './resource.service';
import { PassportV2ShadowService } from './shadow.service';

/** PASSPORT_V2 g5: referrals (s13), resource availability (s16), anonymous journey (s17), Shadow Mode (s18). Extends passport-care and passport-scale through their façades; additive tables; env switches default OFF. */
@Module({
  imports: [PrismaModule, PassportCareModule, PassportScaleModule],
  controllers: [PassportV2PatientController, PassportV2PublicController, PassportV2PartnerController, PassportV2AdminController],
  providers: [PassportV2ReferralService, PassportV2ResourceService, PassportV2JourneyService, PassportV2ShadowService],
  exports: [PassportV2ReferralService, PassportV2ResourceService, PassportV2JourneyService, PassportV2ShadowService],
})
export class PassportV2G5Module {}
