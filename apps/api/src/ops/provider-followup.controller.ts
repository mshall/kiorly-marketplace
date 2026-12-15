import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DEFAULT_MARKET } from '../market/market-core-public';
import {
  FOLLOWUP_APPROVE_ROLES,
  FOLLOWUP_READ_ROLES,
  FOLLOWUP_WRITE_ROLES,
} from './provider-followup';
import { ProviderFollowupService } from './provider-followup.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };

/**
 * R10-20 — Automated provider follow-up workflows.
 * OFF unless CONTROL_CENTER_PROVIDER_FOLLOWUP_AUTOMATION_ENABLED=true.
 * Internal CS tasks + approved notification drafts only — no live external messaging / financial mutations.
 */
@ApiTags('internal back office')
@ApiBearerAuth()
@Controller('admin/internal/control-center/provider-followups')
export class ProviderFollowupController {
  constructor(private readonly svc: ProviderFollowupService) {}

  @Roles(...FOLLOWUP_READ_ROLES)
  @Get('rules')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: list follow-up automation rules (enable/pause/history via runs)' })
  listRules(@CurrentUser() u: AuthUser) {
    return this.svc.listRules(u);
  }

  @Roles(...FOLLOWUP_WRITE_ROLES)
  @Post('rules/seed')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: seed default disabled rules (registration/trial/usage/renewal/payment)' })
  seed(@CurrentUser() u: AuthUser) {
    return this.svc.seedDefaults(u);
  }

  @Roles(...FOLLOWUP_WRITE_ROLES)
  @Post('rules')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: create/update a follow-up rule (financial/external messaging blocked)' })
  upsert(@CurrentUser() u: AuthUser, @Body() body: Record<string, unknown>) {
    return this.svc.upsertRule(u, body);
  }

  @Roles(...FOLLOWUP_WRITE_ROLES)
  @Post('rules/:id/enable')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: enable a rule' })
  enable(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.setEnabled(u, id, true);
  }

  @Roles(...FOLLOWUP_WRITE_ROLES)
  @Post('rules/:id/disable')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: disable a rule' })
  disable(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.setEnabled(u, id, false);
  }

  @Roles(...FOLLOWUP_WRITE_ROLES)
  @Post('rules/:id/pause')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: pause a rule' })
  pause(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.setPaused(u, id, true);
  }

  @Roles(...FOLLOWUP_WRITE_ROLES)
  @Post('rules/:id/resume')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: resume a paused rule' })
  resume(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.setPaused(u, id, false);
  }

  @Roles(...FOLLOWUP_READ_ROLES)
  @Get('runs')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: follow-up run history (audit trail)' })
  runs(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    return this.svc.listRuns(u, q);
  }

  @Roles(...FOLLOWUP_WRITE_ROLES)
  @Post('evaluate')
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'R10-20: evaluate deterministic triggers for one target (cooldown/dedupe/idempotency); creates pending or executes approved internal actions',
  })
  evaluate(@CurrentUser() u: AuthUser, @Body() body: Record<string, unknown>) {
    return this.svc.evaluateTarget(u, {
      targetRef: String(body.targetRef ?? ''),
      targetKind: body.targetKind === 'PROSPECT' ? 'PROSPECT' : 'ORG',
      market: typeof body.market === 'string' ? body.market : DEFAULT_MARKET,
      facts: (typeof body.facts === 'object' && body.facts ? body.facts : {}) as Parameters<
        ProviderFollowupService['evaluateTarget']
      >[1]['facts'],
    });
  }

  @Roles(...FOLLOWUP_APPROVE_ROLES)
  @Post('runs/:id/approve')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: approve a pending run → internal CS task or notification draft' })
  approve(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.approve(u, id);
  }

  @Roles(...FOLLOWUP_WRITE_ROLES)
  @Post('runs/:id/cancel')
  @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'R10-20: cancel a pending/approved run' })
  cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.cancel(u, id);
  }
}
