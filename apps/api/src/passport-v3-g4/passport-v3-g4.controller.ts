import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseGuards, applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly, Public } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { PassportV3G4Guard } from './passport-v3-g4-flags';
import { isIntentRef, previewPublic } from './link-intent-core';
import { LinkIntentService } from './link-intent.service';
import { LinkNotificationService } from './link-notification.service';
import { ASSOCIATION_PATHS, FLAVORS, ROUTE_REGISTRY, auditRegistry, buildAssociation, type Flavor } from './route-registry-core';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const SIGNED = () => applyDecorators(...['X-Kiorly-Client-Key', 'X-Kiorly-Timestamp', 'X-Kiorly-Nonce', 'X-Kiorly-Signature', 'X-Kiorly-Org-Ref'].map((h) => ApiHeader({ name: h, required: h !== 'X-Kiorly-Org-Ref' })));
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Signed-in patient side. Who the caller is, which persona they act as and what they may open are all server-derived; the body carries only the reference, the tab id and the build. */
@ApiTags('passport-v3-g4')
@UseGuards(PassportV3G4Guard)
@Controller('me/passport-v3')
export class PassportV3G4MeController {
  constructor(private readonly links: LinkIntentService) {}
  @ApiOkResponse(OBJ) @Post('links/redeem') @HttpCode(200) @Header('Cache-Control', 'no-store') @ApiOperation({ summary: 'Revalidate an opaque link reference and return the destination route. Executes nothing; a one-time claim is consumed only with confirmed=true' })
  redeem(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.links.redeem(u, { ref: str(b.ref), tabId: str(b.tabId) || undefined, build: typeof b.build === 'number' ? b.build : null, confirmed: b.confirmed === true }); }
  @ApiOkResponse(OBJ) @Post('push/bind') @HttpCode(200) @ApiOperation({ summary: 'Bind one of my devices to the acting context of this tab (a personal push never reaches another context)' })
  bind(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.links.bindDevice(u, { deviceTokenId: str(b.deviceTokenId), tabId: str(b.tabId) || undefined }); }
  @ApiOkResponse(OBJ) @Post('push/clear') @HttpCode(200) @ApiOperation({ summary: 'Logout or persona change: clear push bindings (the client also drops its pending link reference)' })
  clear(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.links.clearBindings(u, { scope: b.scope as 'LOGOUT' | 'PERSONA_CHANGE', tabId: str(b.tabId) || undefined, partition: typeof b.partition === 'string' ? b.partition : undefined }); }
}

/** Anonymous side: a constant, side-effect free answer. Safe for link previews, crawlers and bots (GET changes nothing and discloses nothing, not even whether the reference exists). */
@ApiTags('passport-v3-g4')
@UseGuards(PassportV3G4Guard)
@Controller('public/passport-v3/links')
export class PassportV3G4PublicController {
  @Public() @Get(':ref/preview') @ApiOkResponse(OBJ) @Header('Cache-Control', 'no-store') @Header('X-Robots-Tag', 'noindex, nofollow') @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({ summary: 'Preview of a link reference: always the same body' })
  preview(@Param('ref') ref: string) { if (!isIntentRef(ref)) throw badRequest('INVALID_REF', 'Not a Kiorly link reference'); return previewPublic(); }
}

/** Signed partner side: a product issues or revokes opaque links for ITS OWN organisation and only for the kinds its product may send. */
@ApiTags('partner')
@UseGuards(PassportV3G4Guard)
@Controller('partner/passport-v3')
export class PassportV3G4PartnerController {
  constructor(private readonly auth: PassportPartnerAuthService, private readonly links: LinkIntentService) {}
  @Public() @SIGNED() @Post('link-intents') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Issue an opaque expiring link reference (returned once; only its hash is stored). Supersedes live links for the same object' })
  async issue(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) {
    const a = await this.auth.authenticate(req);
    return this.links.issue({ orgId: a.tenantOrgRef ?? a.orgRef, product: a.product, actor: `org:${a.tenantOrgRef ?? a.orgRef}` }, { kind: str(b.kind), objectRef: str(b.objectRef), patientSub: typeof b.patientSub === 'string' ? b.patientSub : null, ttlMs: typeof b.ttlMs === 'number' ? b.ttlMs : undefined });
  }
  @Public() @SIGNED() @Post('link-intents/:id/revoke') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Revoke a link issued by this organisation (an unknown or foreign id is a 404)' })
  async revoke(@Req() req: PassportPartnerReq, @Param('id') id: string) { const a = await this.auth.authenticate(req); const org = a.tenantOrgRef ?? a.orgRef; return this.links.revoke(org, id, `org:${org}`); }
}

/** Control Center side (TEST tooling): the registry as served, its self-audit, the per-flavor association files, and a notification dry run for a synthetic person. */
@ApiTags('passport-v3-g4-ops')
@UseGuards(PassportV3G4Guard)
@OpsOnly()
@Controller('ops/passport-v3')
export class PassportV3G4OpsController {
  constructor(private readonly links: LinkIntentService, private readonly notify: LinkNotificationService) {}
  @ApiOkResponse(OBJ) @Get('route-registry') @ApiOperation({ summary: 'The one route registry, its consistency audit and the closed association path list' })
  registry() { return { routes: ROUTE_REGISTRY, associationPaths: ASSOCIATION_PATHS, problems: auditRegistry() }; }
  @ApiOkResponse(OBJ) @Get('association') @ApiOperation({ summary: 'Association files this environment would serve per flavor, built from the registry. placeholder=true means NEEDS_HUMAN (Team ID, signing fingerprint)' })
  association(@Query('flavor') flavor: string) {
    const f = (FLAVORS as readonly string[]).includes(flavor) ? (flavor as Flavor) : null;
    if (!f) throw badRequest('INVALID_FLAVOR', `flavor must be one of ${FLAVORS.join(', ')}`);
    return buildAssociation({ flavor: f, teamId: (process.env.APPLE_TEAM_ID ?? '').trim().toUpperCase() || null, fingerprints: (process.env.ANDROID_SHA256_CERT_FINGERPRINTS ?? '').split(',').map((x) => x.trim()).filter(Boolean) });
  }
  @ApiOkResponse(OBJ) @Post('links/issue') @HttpCode(201) @ApiOperation({ summary: 'Issue a platform link (marketplace invitation, TEST fixtures). The reference is returned once' })
  issue(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.links.issue({ orgId: null, product: null, actor: `ops:${u.sub}` }, { kind: str(b.kind), objectRef: str(b.objectRef), patientSub: typeof b.patientSub === 'string' ? b.patientSub : null, ttlMs: typeof b.ttlMs === 'number' ? b.ttlMs : undefined }); }
  @ApiOkResponse(OBJ) @Post('notifications/plan') @HttpCode(200) @ApiOperation({ summary: 'Decide (and record) the notification for a synthetic person: dedupe, quiet hours, bindings, neutral payload. Delivery stays off unless KX_PASSPORT_V3_G4_PUSH_DISPATCH=true (and the push adapter is a sink in TEST)' })
  plan(@Body() b: Record<string, unknown>) { return this.notify.plan({ sub: str(b.sub), ref: str(b.ref), locale: str(b.locale) || undefined, at: typeof b.at === 'string' && !Number.isNaN(Date.parse(b.at)) ? new Date(b.at) : undefined }); }
}
