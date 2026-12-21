import { Controller, Get, Header, NotFoundException, Param, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '@kiorly/platform/common/auth';
import { CmsPublicService } from './cms-public.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

/**
 * Unauthenticated public CMS render endpoints (WS5). Consumes CmsPublishStaging
 * written by ENT-02 publish. Returns JSON and HTML for CDN / Test-host verification.
 */
@ApiTags('public-cms')
@Public()
@Controller('public/cms')
export class CmsPublicController {
  constructor(private readonly cms: CmsPublicService) {}

  @Get(':surface/:type/:market/:slug/pair')
  @ApiOperation({ summary: 'Public CMS document pair (en + ar) for bilingual verification' })
  @ApiOkResponse(OBJ)
  async pair(
    @Param('surface') surface: string,
    @Param('type') type: string,
    @Param('market') market: string,
    @Param('slug') slug: string,
  ) {
    return this.cms.getPair({ surface, type, market, slug });
  }

  @Get(':surface/:type/:market/:slug/html')
  @ApiOperation({ summary: 'Public CMS HTML document (EN or AR) for CDN / Lighthouse' })
  @ApiOkResponse({
    description: 'Sanitized HTML document (dir=rtl for ar)',
    content: { 'text/html': { schema: { type: 'string' } } },
  })
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  async html(
    @Param('surface') surface: string,
    @Param('type') type: string,
    @Param('market') market: string,
    @Param('slug') slug: string,
    @Query('locale') locale = 'en',
    @Res() res: Response,
  ) {
    const doc = await this.cms.getHtml({ surface, type, market, slug, locale });
    if (!doc) {
      res.status(404).type('application/json').send({ code: 'CMS_NOT_FOUND', message: 'No live published CMS document for this key' });
      return;
    }
    res.status(200).type('text/html; charset=utf-8').send(doc);
  }

  @Get(':surface/:type/:market/:slug')
  @ApiOperation({ summary: 'Public CMS document JSON (single locale, default en)' })
  @ApiOkResponse(OBJ)
  async json(
    @Param('surface') surface: string,
    @Param('type') type: string,
    @Param('market') market: string,
    @Param('slug') slug: string,
    @Query('locale') locale = 'en',
  ) {
    const doc = await this.cms.getJson({ surface, type, market, slug, locale });
    if (!doc) throw new NotFoundException({ code: 'CMS_NOT_FOUND', message: 'No live published CMS document for this key' });
    return doc;
  }
}
