import { Global, Module } from '@nestjs/common';
import { OPS_CLINIC_CIRCUITS } from '../common/ports/ops-zone.port';
import { KiorlyClient } from './kiorly.client';

@Global()
@Module({ providers: [KiorlyClient, { provide: OPS_CLINIC_CIRCUITS, useExisting: KiorlyClient }], exports: [KiorlyClient, OPS_CLINIC_CIRCUITS] })
export class KiorlyModule {}
