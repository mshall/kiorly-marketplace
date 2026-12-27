import { Module } from '@nestjs/common';
import { MessagingModule } from '@kiorly/platform/messaging/messaging-public';
import { PassportModule } from '@kiorly/platform/passport/passport-public';
import { PassportV2G4Module } from '../passport-v2-g4/passport-v2-g4-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { LinkIntentService } from './link-intent.service';
import { LinkNotificationService } from './link-notification.service';
import { DirectSendService } from '../common/ports/direct-send.service';
import { PassportV3G4Guard } from './passport-v3-g4-flags';
import { PassportV3G4MeController, PassportV3G4OpsController, PassportV3G4PartnerController, PassportV3G4PublicController } from './passport-v3-g4.controller';

/** PASSPORT V3 group g4: universal links, App Links, single route registry, opaque expiring intents, notification policy (section 09). New tables only (PassportV3*). Switch KX_PASSPORT_V3_G4_LINKS, default OFF. */
@Module({
  imports: [PrismaModule, PassportModule, PassportV2G4Module, MessagingModule],
  controllers: [PassportV3G4MeController, PassportV3G4PublicController, PassportV3G4PartnerController, PassportV3G4OpsController],
  providers: [PassportV3G4Guard, LinkIntentService, LinkNotificationService, DirectSendService],
  exports: [LinkIntentService, LinkNotificationService],
})
export class PassportV3G4Module {}
