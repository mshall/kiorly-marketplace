import { Global, Module } from '@nestjs/common';
import { DataClients } from './data-split/data-clients';
import { DataSplitModule } from './data-split/data-split.module';
import { PrismaService } from './prisma.service';

// DataClients: per-database clients behind the PrismaService seam. Default (DATA_SPLIT_ENABLED not "true"): all three names are the PrismaService instance.
// DataSplitModule (global, inert until used): cross-database events and read replicas; it needs OutboxService, which the global OutboxModule provides.
@Global()
@Module({ imports: [DataSplitModule], providers: [PrismaService, DataClients], exports: [PrismaService, DataClients] })
export class PrismaModule {}
