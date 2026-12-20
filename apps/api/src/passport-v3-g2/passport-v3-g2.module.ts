import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PassportScaleModule } from '../passport-scale/passport-scale-public';
import { PassportV3G2AdminController, PassportV3G2PatientController } from './passport-v3-g2.controller';
import { PassportV3G2Service } from './passport-v3-g2.service';

/** PASSPORT V3 g2: section 05 navigation by stage and section 06 Coming Soon / early access. Additive Pv3G2* tables; env switches, no registry flag. Reuses the ps-07 launch gate and geography. */
@Module({ imports: [PrismaModule, PassportScaleModule], controllers: [PassportV3G2PatientController, PassportV3G2AdminController], providers: [PassportV3G2Service], exports: [PassportV3G2Service] })
export class PassportV3G2Module {}
