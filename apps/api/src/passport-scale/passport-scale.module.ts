import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportGrowthService } from './growth.service';
import { PassportLaunchService } from './launch.service';
import { PassportScaleAdminController } from './passport-scale-admin.controller';
import { PassportScaleMeController, PassportScalePublicController } from './passport-scale-public.controller';
import { PassportSupplyService } from './supply.service';
import { PassportWaitlistService } from './waitlist.service';

/** PASSPORT_SCALE_01 s22 supply intelligence, s23 launch readiness, s24 waitlist, s27 growth measurement (ps-07). Additive tables; no registry flag. */
@Global()
@Module({
  imports: [PrismaModule],
  controllers: [PassportScaleAdminController, PassportScalePublicController, PassportScaleMeController],
  providers: [{ provide: SVC.passportLaunch, useExisting: PassportLaunchService }, PassportSupplyService, PassportLaunchService, PassportWaitlistService, PassportGrowthService],
  exports: [SVC.passportLaunch, PassportLaunchService, PassportSupplyService],
})
export class PassportScaleModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    passportLaunch: PassportLaunchService;
  }
}
