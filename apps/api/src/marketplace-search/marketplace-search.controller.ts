import { Controller, Get, Query } from '@nestjs/common';
import { Public } from '@kiorly/platform/common/auth';
import { MarketplaceSearchService } from './marketplace-search.service';

@Controller('discovery')
export class MarketplaceSearchController {
  constructor(private readonly svc: MarketplaceSearchService) {}
  /** Public provider search served by the MARKETPLACE service; survives a stopped provider service with stale, marked data. */
  @Public() @Get('providers')
  providers(@Query() q: Record<string, unknown>) { return this.svc.search(q); }
}
