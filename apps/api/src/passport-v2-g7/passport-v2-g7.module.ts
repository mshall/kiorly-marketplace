import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportV2AcquisitionService } from './acquisition.service';
import { PassportV2ConnectivityService } from './connectivity.service';
import { PassportV2OpsConsoleService } from './ops-console.service';
import { PassportV2ToolkitService } from './toolkit.service';
import { PassportV2AcquisitionController, PassportV2ConnectivityAdminController, PassportV2ConnectivityController, PassportV2JoinPublicController, PassportV2OpsConsoleController, PassportV2ToolkitController } from './passport-v2-g7.controllers';

/** PASSPORT V2 g7: s22 connectivity, s23 operations console, s24 acquisition economics, s25 provider growth toolkit. Additive tables; env switches only, no registry flag. */
@Module({
  imports: [PrismaModule],
  controllers: [PassportV2ConnectivityController, PassportV2ConnectivityAdminController, PassportV2OpsConsoleController, PassportV2AcquisitionController, PassportV2ToolkitController, PassportV2JoinPublicController],
  providers: [PassportV2ConnectivityService, PassportV2OpsConsoleService, PassportV2AcquisitionService, PassportV2ToolkitService],
})
export class PassportV2G7Module {}
