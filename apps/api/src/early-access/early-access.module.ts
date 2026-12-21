import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';
import { EarlyAccessMeController, EarlyAccessPublicController } from './early-access.controller';
import { EarlyAccessService } from './early-access.service';

/** V7-H s12: early-access preferences, aggregated area readiness and user-initiated referral invites, on top of the existing market waitlist. */
@Module({ imports: [PrismaModule, PassportScaleModule], controllers: [EarlyAccessPublicController, EarlyAccessMeController], providers: [EarlyAccessService] })
export class EarlyAccessModule {}
