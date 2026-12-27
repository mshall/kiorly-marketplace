import { Global, Module, type DynamicModule } from '@nestjs/common';
import { DataClients } from '@kiorly/platform/prisma/data-split/data-clients';
import { COUNSEL_RECORD_SOURCE, buildCounselSource, isCounselSourceFlagOn } from './counsel-source';

/**
 * Binds `COUNSEL_RECORD_SOURCE` (global, so `PayService` and `CommissionPolicyService`, which live in other global modules, both see it). Registers NOTHING unless
 * `COUNSEL_RECORD_SOURCE_REPLICA=true`: the module is inert by default and the token stays unbound exactly as before.
 */
@Global()
@Module({})
export class CounselSourceModule {
  static register(env: NodeJS.ProcessEnv = process.env): DynamicModule {
    if (!isCounselSourceFlagOn(env)) return { module: CounselSourceModule };
    return {
      module: CounselSourceModule,
      providers: [{ provide: COUNSEL_RECORD_SOURCE, inject: [DataClients], useFactory: buildCounselSource }],
      exports: [COUNSEL_RECORD_SOURCE],
    };
  }
}
