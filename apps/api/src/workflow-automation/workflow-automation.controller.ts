import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser, OpsOnly } from '@kiorly/platform/common/auth';
import { WorkflowAutomationService } from './workflow-automation.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const LIST = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } } as const;
const TENANT = /^[A-Za-z0-9:_-]{1,64}$/;

class StartBody { @IsString() @Matches(TENANT) tenant!: string; @IsString() @Matches(/^[a-z0-9_.-]{3,64}$/) workflowId!: string; @IsString() @Matches(/^[A-Za-z0-9:_-]{3,80}$/) eventId!: string; @IsString() @MaxLength(200) title!: string; @IsOptional() @IsBoolean() dryRun?: boolean }
class ReviewBody { @IsString() @MaxLength(32) role!: string }
class MoveBody { @IsIn(['VALIDATED', 'TESTED', 'PENDING_APPROVAL', 'PUBLISHED', 'ACTIVE', 'PAUSED', 'RETIRED', 'DRAFT']) to!: string }
class SwitchBody { @IsIn(['global', 'tenant', 'workflow']) scope!: 'global' | 'tenant' | 'workflow'; @IsOptional() @IsString() @Matches(/^[A-Za-z0-9:_.-]{1,64}$/) ref?: string; @IsBoolean() paused!: boolean }

/** Automation control surface for the Kiorly operations console: Studio (template lifecycle), Platform Automation Center, per-organisation centre, runs. Writes are flag-gated (kiorly.workflow_automation, OFF). */
@ApiTags('workflow automation')
@Controller('admin/automation')
export class WorkflowAutomationController {
  constructor(private readonly svc: WorkflowAutomationService) {}

  @OpsOnly() @Get('status') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Runtime status: flag state, kill switches, registered actions, tax boundary label' })
  status() { return this.svc.status(); }

  @OpsOnly() @Get('templates') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Studio: template catalogue with lifecycle, required reviews and counts' })
  templates() { return this.svc.templates(); }

  @OpsOnly() @Post('templates/:key/review') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Studio: record a review (the author cannot review)' })
  review(@CurrentUser() u: AuthUser, @Param('key') key: string, @Body() b: ReviewBody) { return this.svc.review(u, key, b.role); }

  @OpsOnly() @Post('templates/:key/move') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Studio: move a template through its lifecycle (guarded transitions, dry run for TESTED)' })
  move(@CurrentUser() u: AuthUser, @Param('key') key: string, @Body() b: MoveBody) { return this.svc.move(u, key, b.to); }

  @OpsOnly() @Get('platform-center') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Platform Automation Center: aggregate counts and rates per workflow version, no execution data' })
  platform() { return this.svc.platformCenter(); }

  @OpsOnly() @Get('org-center') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Organization Automation Center for one tenant' })
  org(@Query('tenant') tenant: string) { return this.svc.orgCenter(/^[A-Za-z0-9:_-]{1,64}$/.test(tenant ?? '') ? tenant : 'platform'); }

  @OpsOnly() @Get('executions') @ApiOkResponse(LIST) @ApiOperation({ summary: 'Executions of one tenant' })
  executions(@Query('tenant') tenant: string) { return this.svc.executions(/^[A-Za-z0-9:_-]{1,64}$/.test(tenant ?? '') ? tenant : 'platform'); }

  @OpsOnly() @Post('executions') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Start a workflow (flag-gated; dry run available)' })
  start(@CurrentUser() u: AuthUser, @Body() b: StartBody) { return this.svc.start(u, b.tenant, b.workflowId, b.eventId, b.title, !!b.dryRun); }

  @OpsOnly() @Post('executions/:id/approve') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Approve the exact parameters of a waiting execution (not the starter)' })
  approve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('tenant') tenant: string) { return this.svc.approve(u, tenant, id); }

  @OpsOnly() @Post('switches') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Kill switch: pause or resume globally, per tenant or per workflow' })
  switches(@CurrentUser() u: AuthUser, @Body() b: SwitchBody) { return this.svc.pauseOrKill(u, b.scope, b.ref, b.paused); }
}
