import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportV3AppGrowthService } from './app-growth.service';
import { PassportV3AppGrowthAdminController, PassportV3AppGrowthMeController } from './passport-v3-g5.controllers';

/** PASSPORT V3 g5: s11 Patient App & Marketplace Growth. One additive table; env switch only, no registry flag. */
@Module({ imports: [PrismaModule], controllers: [PassportV3AppGrowthMeController, PassportV3AppGrowthAdminController], providers: [PassportV3AppGrowthService] })
export class PassportV3G5Module {}
