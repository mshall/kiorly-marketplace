import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly, SuperAdminOnly } from '@kiorly/platform/common/auth';
import { ensureOn } from './passport-scale-support';
import type { Audience, GateAction } from './launch-core';
import type { MetricId } from './readiness-core';
import type { ModelParams } from './sensitivity-core';
import { CampaignBody, CostBody, PsDecideBody, DryRunBody, EvaluateBody, EventsBody, PsEvidenceBody, GateQuery, ModelBody, OptOutBody, PsProposeBody, PsReasonBody, SaveScenarioBody, ScenarioBody, ScopeBody, SnapshotBody } from './passport-scale.dto';
import { PassportGrowthService } from './growth.service';
import { PassportLaunchService } from './launch.service';
import { PassportSupplyService, type ReportRequest } from './supply.service';
import { PassportWaitlistService } from './waitlist.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

/**
 * Control Center for PASSPORT_SCALE_01 s22, s23, s24 and s27. Reads: ops roles, inside the caller's authorized markets. Writes: super admin seats. Two people are needed for
 * every live opening of a scope (the proposer can never approve). Nothing here messages anyone or launches anything by itself.
 */
@ApiTags('passport-scale')
@Controller('admin/passport-scale')
export class PassportScaleAdminController {
  constructor(private readonly supply: PassportSupplyService, private readonly launch: PassportLaunchService, private readonly waitlist: PassportWaitlistService, private readonly growth: PassportGrowthService) {}

  // ───────── s22 supply and demand ─────────
  @OpsOnly() @Get('supply/report') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Supply and demand report by market, city, district, specialty, service and provider type (suppressed, deduplicated, with observation period and missing data)' })
  supplyReport(@CurrentUser() u: AuthUser, @Query() q: ReportRequest) { ensureOn('SUPPLY'); return this.supply.report(u, q); }

  @SuperAdminOnly() @Get('supply/export.csv') @ApiOkResponse({ description: 'UTF-8 CSV of protected aggregates', content: { 'text/csv': { schema: { type: 'string' } } } }) @ApiOperation({ summary: 'Protected aggregate export: stricter suppression, rounded counts, no provider identifiers' })
  async supplyExport(@CurrentUser() u: AuthUser, @Query() q: ReportRequest, @Res({ passthrough: true }) res: { setHeader(k: string, v: string): void }) {
    ensureOn('SUPPLY'); const r = await this.supply.exportCsv(u, q);
    res.setHeader('content-type', 'text/csv; charset=utf-8'); res.setHeader('content-disposition', `attachment; filename="${r.filename}"`);
    return new StreamableFile(Buffer.from(r.csv, 'utf8'));
  }

  @SuperAdminOnly() @Post('supply/snapshots') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record one observed availability snapshot for a provider resource (synthetic in TEST)' })
  snapshot(@CurrentUser() u: AuthUser, @Body() b: SnapshotBody) { ensureOn('SUPPLY'); return this.supply.recordSnapshot(u, b); }

  // ───────── s23 readiness and launch ─────────
  @OpsOnly() @Get('launch/scopes') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Every launch scope with its current state' })
  async scopes() { ensureOn('LAUNCH'); return { scopes: await this.launch.list(), summary: await this.launch.summary() }; }

  @OpsOnly() @Get('launch/scopes/:id/history') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Append-only history of one scope' })
  async history(@Param('id') id: string) { ensureOn('LAUNCH'); return { history: await this.launch.history(id) }; }

  @SuperAdminOnly() @Post('launch/scopes') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create a scope (closed, NOT_READY, until a person moves it)' })
  async createScope(@CurrentUser() u: AuthUser, @Body() b: ScopeBody) { ensureOn('LAUNCH'); const r = await this.launch.ensureScope(u, b.scope, { synthetic: b.synthetic, label: b.label }); return { id: r.id, scopeKey: r.scopeKey, synthetic: r.synthetic }; }

  @SuperAdminOnly() @Post('launch/evidence') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record owner evidence for one readiness metric (value, sample, observation time, source)' })
  evidence(@CurrentUser() u: AuthUser, @Body() b: PsEvidenceBody) { ensureOn('LAUNCH'); return this.launch.recordEvidence(u, b.scope, b); }

  @OpsOnly() @Get('launch/metrics') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The documented readiness metrics: weight, normalization, minimum sample, lookback, freshness, owner, version' })
  async metricDefs() { ensureOn('LAUNCH'); const { METRIC_DEFS, READINESS_INDEX_VERSION, STAGE_FLOORS } = await import('./readiness-core'); return { version: READINESS_INDEX_VERSION, metrics: METRIC_DEFS, advisoryStageFloors: STAGE_FLOORS, automaticLaunch: false }; }

  @SuperAdminOnly() @Post('launch/readiness') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Compute the readiness index for a scope (INSUFFICIENT_DATA when evidence is missing); persists the run unless persist is false' })
  readiness(@CurrentUser() u: AuthUser, @Body() b: EvaluateBody) { ensureOn('LAUNCH'); return this.launch.evaluate(u, b.scope, { persist: b.persist !== false }); }

  @OpsOnly() @Post('launch/scenario') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Scenario preview: what the index would be with hypothetical values; stores nothing and moves no state' })
  scenario(@Body() b: ScenarioBody) { ensureOn('LAUNCH'); return this.launch.scenario(b.scope, b.overrides as Partial<Record<MetricId, { value: number; sample?: number }>>); }

  @OpsOnly() @Post('launch/dry-run') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Dry run of a transition: legality, gates, second reviewer, effective gate before and after; writes nothing' })
  dryRun(@CurrentUser() u: AuthUser, @Body() b: DryRunBody) { ensureOn('LAUNCH'); return this.launch.dryRun(u, b.scope, b.toState, b.kind); }

  @SuperAdminOnly() @Post('launch/transitions') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Propose a transition (openings wait for a second person; pausing and stepping back apply at once)' })
  propose(@CurrentUser() u: AuthUser, @Body() b: PsProposeBody) { ensureOn('LAUNCH'); return this.launch.propose(u, b.scope, b); }

  @SuperAdminOnly() @Post('launch/transitions/:id/decision') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Second person approves or rejects a proposed live transition (never the proposer)' })
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: PsDecideBody) { ensureOn('LAUNCH'); return this.launch.decide(u, id, b.decision, b.note); }

  @SuperAdminOnly() @Post('launch/transitions/:id/rollback') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Targeted rollback of one applied step on one scope' })
  rollback(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: PsReasonBody) { ensureOn('LAUNCH'); return this.launch.rollback(u, id, b.reason); }

  @SuperAdminOnly() @Post('launch/kill-switch') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Kill switch: pause discovery everywhere at once (obligations stay open); release needs requalification and two people' })
  kill(@CurrentUser() u: AuthUser, @Body() b: PsReasonBody) { ensureOn('LAUNCH'); return this.launch.killSwitch(u, b.reason); }

  @OpsOnly() @Get('launch/gate') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'What the server gate answers for one context, action and audience' })
  gate(@Query() q: GateQuery) { ensureOn('LAUNCH'); return this.launch.gate(q, (q.action ?? 'LISTING_DISCOVERY') as GateAction, (q.audience ?? 'PUBLIC') as Audience); }

  // ───────── s24 waitlist ─────────
  @OpsOnly() @Get('waitlist/stats') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Waitlist counts by market, city and status; small cohorts are suppressed' })
  stats(@CurrentUser() u: AuthUser) { ensureOn('WAITLIST'); return this.waitlist.stats(this.supply.authorizedMarkets(u)); }

  @SuperAdminOnly() @Post('waitlist/campaigns') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Plan a campaign (a plan only: this module has no sender)' })
  campaign(@CurrentUser() u: AuthUser, @Body() b: CampaignBody) { ensureOn('WAITLIST'); return this.waitlist.createCampaign(u, b); }
  @SuperAdminOnly() @Post('waitlist/campaigns/:id/schedule') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Schedule a campaign (snapshots the audience size only)' })
  schedule(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOn('WAITLIST'); return this.waitlist.schedule(u, id); }
  @SuperAdminOnly() @Post('waitlist/campaigns/:id/prepare') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Prepare delivery: suppression, region, consent version and launch gate are evaluated now; nothing is sent' })
  prepare(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOn('WAITLIST'); return this.waitlist.prepare(u, id); }
  @SuperAdminOnly() @Post('waitlist/campaigns/:id/cancel') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Cancel a campaign' })
  cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { ensureOn('WAITLIST'); return this.waitlist.cancel(u, id); }

  // ───────── s27 growth ─────────
  @OpsOnly() @Get('growth/dictionary') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The versioned event dictionary: allowed purposes, subject kinds, properties and deduplication' })
  dictionary() { ensureOn('GROWTH'); return this.growth.dictionary(); }
  @SuperAdminOnly() @Post('growth/events') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Ingest growth events (validated against the dictionary, pseudonymised, deduplicated, replay safe)' })
  ingest(@CurrentUser() u: AuthUser, @Body() b: EventsBody) { ensureOn('GROWTH'); return this.growth.ingest(u, b.events); }
  @SuperAdminOnly() @Post('growth/opt-out') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Opt subjects out of growth measurement and erase what was stored for them' })
  optOut(@Body() b: OptOutBody) { ensureOn('GROWTH'); return this.growth.optOut(b.subjects); }
  @OpsOnly() @Get('growth/metrics') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Growth metric set (people, accounts, bookings, relationships and records kept apart); COMMERCIAL excludes synthetic and staff traffic' })
  metrics(@Query() q: { from?: string; to?: string; view?: string }) { ensureOn('GROWTH'); return this.growth.metrics(q); }
  @OpsOnly() @Get('growth/hypotheses') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Provisional hypotheses with raw counts, windows, confidence and immature cohorts' })
  hypotheses(@Query() q: { from?: string; to?: string; view?: string }) { ensureOn('GROWTH'); return this.growth.hypotheses(q); }
  @OpsOnly() @Get('growth/costs') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Cost per incremental activation and per first completed Marketplace patient, with the attribution window and cohort comparison' })
  costs(@Query() q: { from?: string; to?: string; view?: string; attributionWindowDays?: string }) { ensureOn('GROWTH'); return this.growth.costs(q); }
  @SuperAdminOnly() @Post('growth/costs') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record a cost line (messaging, incentive, support, attributed acquisition)' })
  addCost(@CurrentUser() u: AuthUser, @Body() b: CostBody) { ensureOn('GROWTH'); return this.growth.addCost(u, b); }
  @OpsOnly() @Post('growth/model') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Run the editable sensitivity model (MODELED, never observed); defaults reproduce 2,340 provider-months, 87,750 activations, 17,550 opt-ins' })
  model(@Body() b: ModelBody) { ensureOn('GROWTH'); return this.growth.model(b.params as Partial<ModelParams> | undefined); }
  @OpsOnly() @Get('growth/scenarios') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Saved sensitivity scenarios and the baseline' })
  scenarios() { ensureOn('GROWTH'); return this.growth.scenarios(); }
  @SuperAdminOnly() @Put('growth/scenarios') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create or edit a sensitivity scenario (versioned, audited)' })
  saveScenario(@CurrentUser() u: AuthUser, @Body() b: SaveScenarioBody) { ensureOn('GROWTH'); return this.growth.saveScenario(u, b.name, b.params as Partial<ModelParams>); }
}
