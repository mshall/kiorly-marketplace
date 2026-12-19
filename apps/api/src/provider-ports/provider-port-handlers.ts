import { Injectable, OnModuleInit } from '@nestjs/common';
import { CatalogService } from '../catalog/catalog-public';
import { PrismaService } from '../prisma/prisma.service';
import { PortRegistry } from '../service-ports/service-ports-public';

/**
 * Handlers of the PROVIDER-owned ports, wired to the existing services. READ operations only in this slice (provider directory, booking status by
 * reference). Booking quote, hold, confirm, cancel and reschedule keep their contract and answer 501 PORT_OP_NOT_WIRED: `booking.service.ts` is held
 * by another change and the saga of design section 7 needs the founder's money-movement gate.
 */
@Injectable()
export class ProviderPortHandlers implements OnModuleInit {
  constructor(private readonly registry: PortRegistry, private readonly catalog: CatalogService, private readonly prisma: PrismaService) {}
  onModuleInit() {
    this.registry.register('provider-directory', 'getProvider', async (i: { id: string }) => {
      const p = await this.catalog.getRow(String(i?.id ?? ''));
      return { id: p.id, nameEn: (p as { nameEn?: string }).nameEn ?? null, specialty: (p as { specialty?: string }).specialty ?? null };
    });
    this.registry.register('provider-directory', 'search', async (i: Record<string, unknown>) => this.catalog.search((i ?? {}) as never));
    this.registry.register('booking', 'statusByReference', async (i: { reference: string }) => {
      const b = i?.reference ? await this.prisma.bookingIntent.findUnique({ where: { id: String(i.reference) }, select: { id: true, status: true, channel: true, startsAt: true, endsAt: true, depositStatus: true, callState: true } }) : null;
      return b ?? null;
    });
  }
}
