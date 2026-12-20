import { Body, Controller, Get, Param, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { badRequest, forbidden } from '@kiorly/platform/common/errors';
import { payOrchestrationOn } from '@kiorly/platform/patient-pay/patient-pay-public';
import { PassportCoverageService, type CoverageInput } from './passport-coverage.service';
import { PassportFinanceIssueService } from './passport-finance-issue.service';
import { PassportFinanceService } from './passport-finance.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const PDF = { description: 'PDF (English, then Arabic right-to-left; or one language with ?lang=)', schema: { type: 'string', format: 'binary' } } as const;
class RefundCheckBody { @IsString() paymentId!: string; @IsInt() @Min(1) amountMinor!: number }
class CoverageBody { @IsString() insurerName!: string; @IsOptional() @IsString() planName?: string; @IsOptional() @IsString() networkName?: string; @IsOptional() @IsString() dependantId?: string; @IsOptional() @IsString() validFrom?: string; @IsOptional() @IsString() validUntil?: string }

/** Patient financial center and insurance readiness (PASSPORT_SCALE_01 s15, s16). The finance routes follow the Kiorly Pay orchestration flag (off: 403 FEATURE_DISABLED). */
@ApiTags('passport-finance')
@Controller('me/passport')
export class PassportFinanceController {
  constructor(private readonly fin: PassportFinanceService, private readonly cov: PassportCoverageService, private readonly issue: PassportFinanceIssueService) {}
  private on() { if (!payOrchestrationOn()) throw forbidden('FEATURE_DISABLED', 'Kiorly Pay orchestration is not enabled', { key: 'KX_PAY_ORCHESTRATION' }); }

  @ApiOkResponse(OBJ) @Get('finance') @ApiOperation({ summary: 'Own financial center: plans (patient or family payer view), receipts, refunds, disputes' })
  center(@CurrentUser() u: AuthUser) { this.on(); return this.fin.center(u.sub); }

  @ApiOkResponse(OBJ) @Post('finance/plans/:id/refund-check') @ApiOperation({ summary: 'Whether and how much of a payment on this plan can be refunded now (independent of marketplace discovery state)' })
  refundCheck(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: RefundCheckBody) { this.on(); return this.fin.refundable(u.sub, id, b.paymentId, b.amountMinor); }

  @ApiOkResponse(OBJ) @Post('finance/plans/:id/installments/:seq/pay-link') @ApiOperation({ summary: 'Payment link for one instalment\'s unpaid remainder (patient or named payer); the same link is returned until that charge settles' })
  payLink(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('seq') seq: string) { this.on(); const n = Number(seq); if (!Number.isInteger(n) || n < 1 || n > 12) throw badRequest('INVALID_SEQ', 'seq must be 1 to 12'); return this.issue.payLink(u.sub, id, n); }

  @ApiQuery({ name: 'lang', required: false, enum: ['en', 'ar'] }) @ApiOkResponse(PDF) @Get('finance/plans/:id/invoice.pdf') @ApiOperation({ summary: 'Co-branded invoice for one plan (payer copy omits the service)' })
  async invoice(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res({ passthrough: true }) res: { setHeader(k: string, v: string): void }, @Query('lang') lang?: string) {
    this.on();
    if (lang !== undefined && lang !== '' && lang !== 'en' && lang !== 'ar') throw badRequest('INVALID_LANG', 'lang must be en or ar');
    const r = await this.fin.invoice(u.sub, id, lang === 'en' || lang === 'ar' ? lang : undefined);
    res.setHeader('content-type', 'application/pdf'); res.setHeader('content-disposition', `attachment; filename="${r.filename}"`);
    return new StreamableFile(r.pdf);
  }

  @ApiOkResponse(OBJ) @Get('coverage') @ApiOperation({ summary: 'Own coverage rows with status and trust label (source and time)' })
  coverage(@CurrentUser() u: AuthUser) { return this.cov.list(u.sub); }

  @ApiOkResponse(OBJ) @Post('coverage') @ApiOperation({ summary: 'Enter coverage (always recorded as PATIENT_ENTERED)' })
  addCoverage(@CurrentUser() u: AuthUser, @Body() b: CoverageBody) { return this.cov.add(u.sub, b as CoverageInput); }

  @ApiQuery({ name: 'service', required: true }) @ApiOkResponse(OBJ) @Get('coverage/:id/eligibility') @ApiOperation({ summary: 'What this coverage row can be relied on for; never a reimbursement promise' })
  eligibility(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('service') service: string) { return this.cov.eligibility(u.sub, id, service); }

  @ApiOkResponse(OBJ) @Get('coverage/:id/network-filter') @ApiOperation({ summary: 'The approved network filter for directory search: the network name only' })
  networkFilter(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.cov.networkFilter(u.sub, id); }
}
