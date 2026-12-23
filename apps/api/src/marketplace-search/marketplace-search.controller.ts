import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@kiorly/platform/common/auth';
import { MarketplaceSearchService } from './marketplace-search.service';

@ApiTags('discovery')
@Controller('discovery')
export class MarketplaceSearchController {
  constructor(private readonly svc: MarketplaceSearchService) {}
  /** Public provider search served by the MARKETPLACE service; survives a stopped provider service with stale, marked data. */
  @Public() @Get('providers') @ApiOperation({ summary: 'Public provider search (marketplace-served; falls back to the cached copy, marked, when the provider service is down)' }) @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  providers(@Query() q: Record<string, unknown>) { return this.svc.search(q); }
}
