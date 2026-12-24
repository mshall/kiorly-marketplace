import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, OpsOnly } from '@kiorly/platform/common/auth';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { Header } from '@nestjs/common';
import { RxRelayMetricsService } from './rx-metrics.service';
import { toPrometheus } from './rx-metrics.core';
import { RxRelayService } from './rx-relay.service';
import { RxRelayRetentionService } from './rx-retention.service';

class RxRelayNoteBody { @IsOptional() @IsString() @MinLength(3) @MaxLength(500) note?: string }
class RequiredNoteBody { @IsString() @MinLength(3) @MaxLength(500) note!: string }
class BindBody {
  /** Why ops sends this prescription to that pharmacy (kept in the audit log, never sent anywhere). */
  @IsString() @MinLength(3) @MaxLength(500) note!: string;
  @IsString() @MinLength(1) @MaxLength(200) clinicId!: string;
  @IsString() @MinLength(1) @MaxLength(200) encounterId!: string;
  @IsString() @MinLength(1) @MaxLength(100) registrationId!: string;
  @IsOptional() @IsIn(['OPS']) source?: 'OPS';
}

class RetentionBody { @IsOptional() @IsBoolean() dryRun?: boolean }

/** eRx relay monitor for Kiorly ops (admin-visible failure state): stats, list, replay, dismiss and an explicit "send this prescription to that pharmacy". Ids and closed codes only; never a payload. */
@ApiTags('ops')
@ApiExcludeController()
@OpsOnly()
@Controller('admin/rx-relay')
export class RxRelayController {
  constructor(private readonly relay: RxRelayService, private readonly prisma: PrismaService, private readonly retention: RxRelayRetentionService, private readonly metricsSvc: RxRelayMetricsService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads) {}

  @Get() async list(@Query('status') status?: string, @Query('registrationId') registrationId?: string, @Query('clinicId') clinicId?: string, @Query('take') take?: string) {
    const items = await this.relay.list({ status, registrationId, clinicId, take: take ? Number(take) : undefined });
    const ids = [...new Set(items.map((i) => i.registrationId).filter((x): x is string => !!x))];
    const regs = ids.length ? await this.providerOwned.partnerRegistration.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
    return { stats: await this.relay.stats(), items: items.map((i) => ({ ...i, registrationName: regs.find((r) => r.id === i.registrationId)?.name ?? null })) };
  }
  /** Pharmacies ops can bind a prescription to (active registrations of kind PHARMACY; names only). */
  @Get('pharmacies') async pharmacies() { return this.providerOwned.partnerRegistration.findMany({ where: { kind: 'PHARMACY', active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }); }
  @Get('stats') stats() { return this.relay.stats(); }
  /** Funnel, delivery lag percentiles, retries, parked age and per pharmacy delivery for ops (aggregates and opaque ids only). `hours` 1 to 2160, default 24. */
  @Get('metrics') metrics(@Query('hours') hours?: string) { return this.metricsSvc.metrics({ windowHours: hours ? Number(hours) : undefined }); }
  /** The same numbers as Prometheus text for the monitoring stack (ops authenticated). */
  @Get('metrics.prom') @Header('Content-Type', 'text/plain; version=0.0.4') async metricsProm(@Query('hours') hours?: string) { return toPrometheus(await this.metricsSvc.metrics({ windowHours: hours ? Number(hours) : undefined })); }

  @Post(':id/replay') @HttpCode(200) async replay(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: RxRelayNoteBody) {
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'rx_relay.replay', resource: 'RxRelayDelivery', resourceId: id, metadata: { note: b?.note ?? null } } });
    return this.relay.replay(id);
  }
  @Post(':id/dismiss') @HttpCode(200) async dismiss(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: RequiredNoteBody) {
    await this.prisma.auditLog.create({ data: { actor: u.sub, action: 'rx_relay.dismiss', resource: 'RxRelayDelivery', resourceId: id, metadata: { note: b.note } } });
    return this.relay.dismiss(id);
  }
  @Post('bind') @HttpCode(200) bind(@CurrentUser() u: AuthUser, @Body() b: BindBody) {
    return this.relay.bind({ clinicId: b.clinicId, encounterId: b.encounterId, registrationId: b.registrationId, source: 'OPS', actor: u.sub, note: b.note });
  }

  /** Retention policy in force and what a sweep would do (read only). */
  @Get('retention') async retentionStatus() { return this.retention.run({ dryRun: true }); }
  /** Runs the sweep now (payload drop; row deletion only when the deployment enabled RX_RELAY_HARD_DELETE and only after the 10 year floor). dryRun defaults to true. */
  @Post('retention/run') @HttpCode(200) async retentionRun(@CurrentUser() u: AuthUser, @Body() b: RetentionBody) { return this.retention.run({ dryRun: b.dryRun !== false, actor: u.sub }); }
}
