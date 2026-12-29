import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';
import { PatientProfileOps } from '../common/ports/patient-profile-ops';
import { AppControlService } from './app-control.service';
import { AppControlAdminController, AppControlMeController } from './passport-v3-g3.controller';
import { PassportV3G3Guard } from './passport-v3-g3-flags';

/** PASSPORT V3 group g3: Control Center and remote activation (s07), Marketplace activation and continuity (s08). New tables only (PassportV3*). Reuses ps-07 launch scopes and the V2 g5 mode mapping. */
@Module({
  imports: [PrismaModule, PassportScaleModule],
  controllers: [AppControlMeController, AppControlAdminController],
  providers: [PassportV3G3Guard, AppControlService, PatientProfileOps],
  exports: [AppControlService],
})
export class PassportV3G3Module {}
