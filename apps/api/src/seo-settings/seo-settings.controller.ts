import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags, ApiParam } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser, Public, Roles, type AuthUser } from '@kiorly/platform/common/auth';
import { SEO_ROLES } from './seo-access';
import { SeoSettingsService } from './seo-settings.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

/**
 * Public, signed, cacheable read of the effective SEO settings of a surface (contract kiorex.seo-settings.v1). Everything in it ends up in public page
 * source anyway (titles, verification tokens, analytics ids); no draft or pending version, no person. `X-Kx-Seo-Signature: v1=<hmac-sha256 hex>` over
 * the exact body when SEO_SETTINGS_SIGNING_KEY is set; consumers configured with the key refuse an unsigned or mismatching body and keep their defaults.
 */
@ApiTags('public-site')
@Controller('public/seo-settings')
export class SeoSettingsPublicController {
  constructor(private readonly svc: SeoSettingsService) {}

  @Public() @Get(':surface') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Public: effective SEO settings of a surface (kiorly-marketplace | kiorly-site), signed, 60 s cache, ETag' })
  async read(@Param('surface') surface: string, @Req() req: Request, @Res() res: Response) {
    const { body, signature, etag } = await this.svc.publicBody(surface);
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300', ETag: etag, 'X-Robots-Tag': 'noindex', ...(signature ? { 'X-Kx-Seo-Signature': signature } : {}) });
    if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
    res.status(200).send(body);
  }
}

/** Ops console: SEO settings (Marketing). Per-surface role check in the service; ROBOTS and REDIRECTS are maker-checker. Every write is versioned and audited. */
@ApiTags('ops')
@Roles(...SEO_ROLES)
@Controller('admin/seo-settings')
export class SeoSettingsAdminController {
  constructor(private readonly svc: SeoSettingsService) {}

  @Get(':surface') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Effective settings, pending approvals and the recent history of every section' })
  overview(@CurrentUser() u: AuthUser, @Param('surface') surface: string) { return this.svc.overview(u, surface); }

  @Get(':surface/:section/versions') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Every version of a section with its payload, newest first' })
  versions(@CurrentUser() u: AuthUser, @Param('surface') surface: string, @Param('section') section: string) { return this.svc.versions(u, surface, section); }

  @Post(':surface/:section/validate') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Check a payload; writes nothing' })
  validate(@CurrentUser() u: AuthUser, @Param('surface') surface: string, @Param('section') section: string, @Body() b: { payload?: unknown }) { return this.svc.validate(u, surface, section, b?.payload); }

  @Post(':surface/:section') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Save a new version ({ payload, reason }). ROBOTS and REDIRECTS wait for a second person; the others are live at once' })
  propose(@CurrentUser() u: AuthUser, @Param('surface') surface: string, @Param('section') section: string, @Body() b: { payload?: unknown; reason?: unknown }) { return this.svc.propose(u, surface, section, b); }

  @Post(':surface/:section/rollback') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'New version with the payload of an older one ({ version, reason }); maker-checker sections wait for approval again' })
  rollback(@CurrentUser() u: AuthUser, @Param('surface') surface: string, @Param('section') section: string, @Body() b: { version?: unknown; reason?: unknown }) { return this.svc.rollback(u, surface, section, b); }

  @Post(':surface/versions/:id/approve') @ApiParam({ name: 'surface', type: String, description: 'ROBOTS or REDIRECTS (the version id decides; kept in the path for the console)' }) @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'A different person with write rights approves a pending ROBOTS or REDIRECTS version' })
  approve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b?: { note?: unknown }) { return this.svc.approve(u, id, b?.note); }

  @Post(':surface/versions/:id/reject') @ApiParam({ name: 'surface', type: String, description: 'ROBOTS or REDIRECTS (the version id decides; kept in the path for the console)' }) @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'A different person rejects a pending version (kept in the history)' })
  reject(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b?: { note?: unknown }) { return this.svc.reject(u, id, b?.note); }

  @Post(':surface/versions/:id/withdraw') @ApiParam({ name: 'surface', type: String, description: 'ROBOTS or REDIRECTS (the version id decides; kept in the path for the console)' }) @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The maker withdraws a pending version' })
  withdraw(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.withdraw(u, id); }
}
