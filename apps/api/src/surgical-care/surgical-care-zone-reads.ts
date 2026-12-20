import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ZoneReads } from '../prisma/zone-reads';

/** Read port of the tables this module owns (SurgicalCase, SurgicalActorScope): shared code reads them through ZoneReads, never through Prisma (boundary rule R4). Read-only view of the owner's own delegate. */
@Injectable()
export class SurgicalCareZoneReads implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly reads: ZoneReads) {}
  onModuleInit(): void {
    this.reads.provide('SurgicalCase', this.prisma.surgicalCase);
    this.reads.provide('SurgicalActorScope', this.prisma.surgicalActorScope);
  }
}
