import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, UseGuards, applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly, Public } from '@kiorly/platform/common/auth';
import { ApiError, badRequest } from '@kiorly/platform/common/errors';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { PassportV2G4Guard } from './passport-v2-g4-flags';
import { PERSONAS, type Persona } from './persona-core';
import { PersonaService } from './persona.service';
import { ProviderIdentityService } from './provider-identity.service';
import { mayContact, patientListTransfer, type ContactRequest } from './provider-transition-core';
import { ProviderTransitionService } from './provider-transition.service';
import { ServiceCatalogService } from './service-catalog.service';
import type { DuplicateState } from './provider-identity-core';
import type { MappingStatus } from './service-catalog-core';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const SIGNED = () => applyDecorators(...['X-Kiorly-Client-Key', 'X-Kiorly-Timestamp', 'X-Kiorly-Nonce', 'X-Kiorly-Signature', 'X-Kiorly-Org-Ref'].map((h) => ApiHeader({ name: h, required: h !== 'X-Kiorly-Org-Ref' })));
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const date = (v: unknown, name: string) => { const d = new Date(String(v ?? '')); if (Number.isNaN(d.getTime())) throw badRequest('INVALID_DATE', `${name} must be a date`); return d; };

/** Patient, professional and signed-in-account side: personas, publication consent, own transition choices, and the public concept list. */
@ApiTags('passport-v2-g4')
@UseGuards(PassportV2G4Guard)
@Controller('me/passport-v2')
export class PassportV2G4MeController {
  constructor(private readonly personas: PersonaService, private readonly providers: ProviderIdentityService, private readonly transitions: ProviderTransitionService) {}

  @ApiOkResponse(OBJ) @Get('personas') @ApiOperation({ summary: 'Personas this sign-in could act as (derived by the server)' })
  available(@CurrentUser() u: AuthUser) { return this.personas.available(u); }
  @ApiOkResponse(OBJ) @Post('personas/switch') @HttpCode(200) @ApiOperation({ summary: 'Act as one persona in one tab; privileged personas need fresh MFA (401/403 STEP_UP_REQUIRED)' })
  switch(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) {
    if (!PERSONAS.includes(b.persona as Persona)) throw badRequest('INVALID_PERSONA', 'Unknown persona');
    return this.personas.switch(u, { tabId: str(b.tabId), persona: b.persona as Persona, subjectRef: str(b.subjectRef) || undefined, orgId: str(b.orgId) || undefined, branchId: str(b.branchId) || undefined });
  }
  @ApiOkResponse(OBJ) @Get('personas/current') @ApiOperation({ summary: 'The tab\'s acting context; a revoked one tells the client to clear that partition' })
  current(@CurrentUser() u: AuthUser, @Query('tabId') tabId: string) { return this.personas.current(u, String(tabId ?? '')); }
  @ApiOkResponse(OBJ) @Post('personas/sign-out') @HttpCode(200) @ApiOperation({ summary: 'End one persona in every tab; other personas stay' })
  out(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { if (!PERSONAS.includes(b.persona as Persona)) throw badRequest('INVALID_PERSONA', 'Unknown persona'); return this.personas.signOutPersona(u, b.persona as Persona); }
  @ApiOkResponse(OBJ) @Post('personas/sign-out-all') @HttpCode(200) @ApiOperation({ summary: 'Shared-device sign-out of every context of this browser session' })
  outAll(@CurrentUser() u: AuthUser) { return this.personas.signOutEverything(u); }
  @ApiOkResponse(OBJ) @Post('personas/check-access') @HttpCode(200) @ApiOperation({ summary: 'Server verdict for patient-owned data from the tab\'s context (employment never unlocks it)' })
  check(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) {
    if (!['PERSONAL_RECORD', 'PAYMENT', 'SCHEDULE'].includes(str(b.kind))) throw badRequest('INVALID_KIND', 'kind must be PERSONAL_RECORD, PAYMENT or SCHEDULE');
    return this.personas.mayAccess(u, str(b.tabId), { kind: b.kind as never, subjectSub: str(b.subjectSub) });
  }

  @ApiOkResponse(OBJ) @Get('professional/:practitionerId/sites') @ApiOperation({ summary: 'Each affiliated site with its own decision (own profile only)' })
  async sites(@CurrentUser() u: AuthUser, @Param('practitionerId') id: string) { await this.providers.assertOwnProfile(u.sub, id); return this.providers.sites(id); }
  @ApiOkResponse(OBJ) @Put('professional/:practitionerId/publication/:facilityId') @ApiOperation({ summary: 'Grant or withdraw consent to be published at one site (own profile only)' })
  consent(@CurrentUser() u: AuthUser, @Param('practitionerId') id: string, @Param('facilityId') f: string, @Body() b: Record<string, unknown>) { return this.providers.setConsent(u.sub, id, f, b.grant === true); }

  @ApiOkResponse(OBJ) @Get('transitions/tasks') @ApiOperation({ summary: 'Own appointments affected by a provider departure or closure' })
  tasks(@CurrentUser() u: AuthUser) { return this.transitions.myTasks(u.sub); }
  @ApiOkResponse(OBJ) @Post('transitions/tasks/:id/choose') @HttpCode(200) @ApiOperation({ summary: 'Patient chooses; nothing is moved to another provider without this choice' })
  choose(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.transitions.choose(u.sub, id, str(b.choice)); }
}

@ApiTags('passport-v2-g4')
@UseGuards(PassportV2G4Guard)
@Controller('public/passport-v2')
export class PassportV2G4PublicController {
  constructor(private readonly catalog: ServiceCatalogService) {}
  @Public() @ApiOkResponse(OBJ) @Get('service-concepts') @ApiOperation({ summary: 'ACTIVE service concepts with four-language names; no reviewer identities, no unapproved preparation text' })
  list(@Query('category') category?: string) { return this.catalog.publicList(category); }
}

/** Provider side (signed Kiorly partner request): the authenticated organisation is the only organisation whose records it can touch. */
@ApiTags('partner')
@UseGuards(PassportV2G4Guard)
@Controller('partner/passport-v2')
export class PassportV2G4PartnerController {
  constructor(private readonly auth: PassportPartnerAuthService, private readonly catalog: ServiceCatalogService, private readonly providers: ProviderIdentityService, private readonly transitions: ProviderTransitionService) {}
  private async org(req: PassportPartnerReq) { const a = await this.auth.authenticate(req); const org = a.tenantOrgRef ?? a.orgRef; return { org, actor: `org:${org}` }; }

  @Public() @SIGNED() @ApiOkResponse(OBJ) @Put('services') @ApiOperation({ summary: 'Declare a local service; returns CANDIDATE concepts (never auto-approved). Unmapped services stay usable locally' })
  async reg(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); return this.catalog.registerLocal(org, actor, b as never); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('services') @ApiOperation({ summary: 'Own local services and mapping status' })
  async mine(@Req() req: PassportPartnerReq) { const { org } = await this.org(req); return this.catalog.listLocal(org); }

  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('providers/:practitionerId/sites/:facilityId') @ApiOperation({ summary: 'Eligibility of one professional at one of the organisation\'s own sites (reason codes only)' })
  async site(@Req() req: PassportPartnerReq, @Param('practitionerId') p: string, @Param('facilityId') f: string) { const { org } = await this.org(req); await this.providers.assertFacilityOf(org, f); return this.providers.siteDecision(p, f); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('providers/:practitionerId/busy') @ApiOperation({ summary: 'Busy blocks of the professional across all facilities; other facilities appear as opaque BUSY' })
  async busy(@Req() req: PassportPartnerReq, @Param('practitionerId') p: string, @Query('facilityId') f: string, @Query('from') from: string, @Query('to') to: string) { const { org } = await this.org(req); await this.providers.assertFacilityOf(org, String(f)); return this.providers.busyFor(p, String(f), date(from, 'from'), date(to, 'to')); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('affiliations/:id/dispute') @HttpCode(201) @ApiOperation({ summary: 'Dispute an affiliation at one of the organisation\'s own sites; that site only is stopped until decided' })
  async dispute(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); await this.providers.assertAffiliationOf(org, id); return this.providers.openDispute(actor, id, str(b.reason)); }

  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('transitions') @HttpCode(201) @ApiOperation({ summary: 'Create a dated departure or closure (draft)' })
  async create(@Req() req: PassportPartnerReq, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); return this.transitions.create(org, actor, b as never); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('transitions/:id') @ApiOperation({ summary: 'Transition, tasks, custody plan, whether access is still active' })
  async view(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org } = await this.org(req); return this.transitions.view(org, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('transitions/:id/preview') @ApiOperation({ summary: 'The review tasks a schedule would create' })
  async preview(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org } = await this.org(req); return this.transitions.preview(org, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('transitions/:id/schedule') @HttpCode(200) @ApiOperation({ summary: 'Schedule; a date already due takes effect at once and removes former access' })
  async schedule(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); return this.transitions.schedule(org, actor, id, b as never); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('transitions/:id/cancel') @HttpCode(200) @ApiOperation({ summary: 'Cancel before it takes effect' })
  async cancel(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org, actor } = await this.org(req); return this.transitions.cancel(org, actor, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('transitions/tasks/:taskId/resolve') @HttpCode(200) @ApiOperation({ summary: 'Resolve a facility-owned task (never a patient\'s own appointment decision)' })
  async resolve(@Req() req: PassportPartnerReq, @Param('taskId') id: string, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); return this.transitions.resolve(org, actor, id, str(b.note) || undefined); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Put('transitions/:id/custody') @ApiOperation({ summary: 'Closure custody plan draft' })
  async custody(@Req() req: PassportPartnerReq, @Param('id') id: string, @Body() b: Record<string, unknown>) { const { org, actor } = await this.org(req); return this.transitions.saveCustody(org, actor, id, b as never); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('transitions/:id/custody/submit') @HttpCode(200) @ApiOperation({ summary: 'Submit the custody plan for two-person Kiorly review' })
  async submit(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org, actor } = await this.org(req); return this.transitions.submitCustody(org, actor, id); }
  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('transitions/:id/patient-list') @ApiOperation({ summary: 'Always refused: a transition never moves a patient list' })
  async list(@Req() req: PassportPartnerReq, @Param('id') id: string) { const { org } = await this.org(req); await this.transitions.view(org, id); const r = patientListTransfer(); throw new ApiError(403, r.reason, 'A transition never moves a patient list; patients choose'); }
}

/** Kiorly operations side. */
@ApiTags('passport-v2-g4-ops')
@UseGuards(PassportV2G4Guard)
@OpsOnly()
@Controller('ops/passport-v2')
export class PassportV2G4OpsController {
  constructor(private readonly catalog: ServiceCatalogService, private readonly providers: ProviderIdentityService, private readonly transitions: ProviderTransitionService) {}

  @ApiOkResponse(OBJ) @Post('concepts') @HttpCode(201) @ApiOperation({ summary: 'Create a draft service concept with a stable id' })
  create(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.catalog.createConcept(u.sub, b as never); }
  @ApiOkResponse(OBJ) @Put('concepts/:id') @ApiOperation({ summary: 'Edit a concept: new version, back to DRAFT' })
  edit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.catalog.editConcept(id, u.sub, b as never); }
  @ApiOkResponse(OBJ) @Post('concepts/:id/activate') @HttpCode(200) @ApiOperation({ summary: 'Activate (a reviewer other than the editor)' })
  activate(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.catalog.activate(id, u.sub); }
  @ApiOkResponse(OBJ) @Post('concepts/:id/translations/:locale/approve') @HttpCode(200) @ApiOperation({ summary: 'Mark a reviewed translation APPROVED' })
  tr(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('locale') l: string) { if (!['en', 'ar', 'fr', 'es'].includes(l)) throw badRequest('INVALID_LOCALE', 'en, ar, fr or es'); return this.catalog.approveTranslation(id, u.sub, l as never); }
  @ApiOkResponse(OBJ) @Get('concepts/:id/versions') @ApiOperation({ summary: 'Version history' })
  versions(@Param('id') id: string) { return this.catalog.versions(id); }
  @ApiOkResponse(OBJ) @Get('mappings') @ApiOperation({ summary: 'Mapping review queue' })
  queue(@Query('status') status?: string) { return this.catalog.queue((status as MappingStatus) || 'CANDIDATE'); }
  @ApiOkResponse(OBJ) @Post('mappings/:id/decision') @HttpCode(200) @ApiOperation({ summary: 'Approve or reject a mapping (not by the proposer; warnings acknowledged)' })
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { if (b.decision !== 'APPROVE' && b.decision !== 'REJECT') throw badRequest('INVALID_DECISION', 'APPROVE or REJECT'); return this.catalog.decide(id, u.sub, b as never); }
  @ApiOkResponse(OBJ) @Post('equivalences') @HttpCode(201) @ApiOperation({ summary: 'Record a validated equivalence between two concepts (needed to compare prices across them)' })
  eq(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.catalog.validateEquivalence(u.sub, b as never); }
  @ApiOkResponse(OBJ) @Post('equivalences/:id/withdraw') @HttpCode(200) @ApiOperation({ summary: 'Withdraw an equivalence' })
  wd(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.catalog.withdrawEquivalence(id, u.sub); }
  @ApiOkResponse(OBJ) @Post('price-comparability') @HttpCode(200) @ApiOperation({ summary: 'Whether two offers may be compared; reason codes when not' })
  cmp(@Body() b: Record<string, unknown>) { return this.catalog.compare(b.a as never, b.b as never); }
  @ApiOkResponse(OBJ) @Post('concepts/merge') @HttpCode(200) @ApiOperation({ summary: 'Merge two concepts (reversible; bookings untouched)' })
  merge(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.catalog.merge(u.sub, str(b.survivorId), str(b.absorbedId)); }
  @ApiOkResponse(OBJ) @Post('concepts/split') @HttpCode(200) @ApiOperation({ summary: 'Split a concept into existing ACTIVE children (reversible)' })
  split(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.catalog.split(u.sub, str(b.sourceId), (b.children ?? []) as never, (b.assign ?? {}) as never); }
  @ApiOkResponse(OBJ) @Post('restructures/:id/undo') @HttpCode(200) @ApiOperation({ summary: 'Undo a merge or split exactly' })
  undo(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.catalog.undo(id, u.sub); }

  @ApiOkResponse(OBJ) @Post('disputes/:id/decision') @HttpCode(200) @ApiOperation({ summary: 'Decide an affiliation dispute (not the person who raised it)' })
  dd(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { if (b.decision !== 'UPHELD' && b.decision !== 'DISMISSED') throw badRequest('INVALID_DECISION', 'UPHELD or DISMISSED'); return this.providers.decideDispute(id, u.sub, b.decision); }
  @ApiOkResponse(OBJ) @Post('providers/:practitionerId/duplicate-scan') @HttpCode(200) @ApiOperation({ summary: 'Open review cases for likely duplicate profiles (never merges)' })
  scan(@CurrentUser() u: AuthUser, @Param('practitionerId') id: string) { return this.providers.scan(u.sub, id); }
  @ApiOkResponse(OBJ) @Get('duplicate-cases') @ApiOperation({ summary: 'Duplicate review queue' })
  dq(@Query('status') s?: string) { return this.providers.queue((s as DuplicateState) || 'OPEN'); }
  @ApiOkResponse(OBJ) @Post('duplicate-cases/:id/decision') @HttpCode(200) @ApiOperation({ summary: 'Merge, keep separate, escalate or unmerge (reviewer is not the opener)' })
  dc(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.providers.decideDuplicate(id, u.sub, str(b.decision) as DuplicateState, str(b.survivorId) || undefined); }

  @ApiOkResponse(OBJ) @Post('custody/:planId/review') @HttpCode(200) @ApiOperation({ summary: 'Review a closure custody plan; two different reviewers approve' })
  cr(@CurrentUser() u: AuthUser, @Param('planId') id: string, @Body() b: Record<string, unknown>) { if (b.decision !== 'APPROVE' && b.decision !== 'REJECT') throw badRequest('INVALID_DECISION', 'APPROVE or REJECT'); return this.transitions.reviewCustody(u.sub, id, b.decision); }
  @ApiOkResponse(OBJ) @Post('transitions/sweep') @HttpCode(200) @ApiOperation({ summary: 'Apply due transitions and default unanswered appointment tasks now' })
  sweep(@CurrentUser() u: AuthUser) { return this.transitions.sweep(`ops:${u.sub}`); }
  @ApiOkResponse(OBJ) @Post('transitions/contact-check') @HttpCode(200) @ApiOperation({ summary: 'Whether a notice to a patient about a transition is permitted' })
  contact(@Body() b: Record<string, unknown>) { return mayContact(b as unknown as ContactRequest); }
}
