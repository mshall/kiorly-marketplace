import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Public } from '@kiorly/platform/common/auth';
import { forbidden } from '@kiorly/platform/common/errors';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { payOrchestrationOn } from '@kiorly/platform/patient-pay/patient-pay-public';
import { PassportCoverageService } from './passport-coverage.service';
import { PassportFinanceIssueService } from './passport-finance-issue.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const SIGNED = () => (target: object, key?: string | symbol, d?: PropertyDescriptor) => {
  for (const h of ['X-Kiorly-Client-Key', 'X-Kiorly-Timestamp', 'X-Kiorly-Nonce', 'X-Kiorly-Signature', 'X-Kiorly-Org-Ref']) ApiHeader({ name: h, required: h !== 'X-Kiorly-Org-Ref' })(target, key as string, d as PropertyDescriptor);
};

class IssuePlanBody {
  @IsString() @Matches(ID) bookingId!: string;
  @IsString() @MinLength(8) @MaxLength(120) idempotencyKey!: string;
  @IsIn(['QUOTE', 'DEPOSIT_PLAN', 'INSTALLMENTS', 'INVOICE']) kind!: 'QUOTE' | 'DEPOSIT_PLAN' | 'INSTALLMENTS' | 'INVOICE';
  @IsInt() @Min(1) @Max(2_147_483_647) totalMinor!: number;
  @IsString() @MinLength(1) @MaxLength(120) sellerName!: string;
  @IsOptional() @IsString() @Matches(/^[A-Z]{3}$/) currency?: string;
  @IsOptional() @IsInt() @Min(1) @Max(12) count?: number;
  @IsString() @MaxLength(40) firstDueAt!: string;
  @IsOptional() @IsInt() @Min(1) @Max(90) intervalDays?: number;
  @IsOptional() @IsString() @MaxLength(160) serviceLabel?: string;
}
class BenefitBody { @IsString() @MaxLength(60) serviceCode!: string; @IsBoolean() covered!: boolean; @IsOptional() @IsInt() @Min(0) copayMinor?: number; @IsOptional() @IsInt() @Min(0) @Max(10000) coinsuranceBps?: number; @IsOptional() @IsInt() @Min(0) annualLimitMinor?: number }
class ApprovalBody { @IsString() @MaxLength(80) ref!: string; @IsString() @MaxLength(60) serviceCode!: string; @IsIn(['APPROVED', 'DENIED', 'PENDING']) status!: 'APPROVED' | 'DENIED' | 'PENDING'; @IsOptional() @IsString() @MaxLength(40) decidedAt?: string }
class RecordCoverageBody {
  @IsString() @Matches(ID) bookingId!: string;
  @IsString() @MinLength(1) @MaxLength(120) insurerName!: string;
  @IsOptional() @IsString() @MaxLength(120) planName?: string;
  @IsOptional() @IsString() @MaxLength(120) networkName?: string;
  @IsOptional() @IsString() @MaxLength(10) validFrom?: string;
  @IsOptional() @IsString() @MaxLength(10) validUntil?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => BenefitBody) benefits?: BenefitBody[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ApprovalBody) approvals?: ApprovalBody[];
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) @MaxLength(80, { each: true }) claimRefs?: string[];
}

/**
 * Provider side of the patient financial center and insurance readiness (PASSPORT_SCALE_01 s15, s16). Signed Kiorly partner request: the authenticated organisation is the
 * issuer, and it can act only on bookings it owns. It sees money and state, never the patient's identity. Plans follow KX_PAY_ORCHESTRATION; coverage follows kiorly.patient_insurance.
 */
@ApiTags('partner')
@Controller('partner/passport')
export class PassportFinancePartnerController {
  constructor(private readonly auth: PassportPartnerAuthService, private readonly issue: PassportFinanceIssueService, private readonly cov: PassportCoverageService) {}
  private on() { if (!payOrchestrationOn()) throw forbidden('FEATURE_DISABLED', 'Kiorly Pay orchestration is not enabled', { key: 'KX_PAY_ORCHESTRATION' }); }

  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('finance/plans') @HttpCode(201) @ApiOperation({ summary: 'Issue a quote, deposit plan, instalment plan or invoice for a booking of this organisation (no charge is made; idempotent on idempotencyKey)' })
  async issuePlan(@Req() req: PassportPartnerReq, @Body() b: IssuePlanBody) { this.on(); const a = await this.auth.authenticate(req); return this.issue.issue(a.tenantOrgRef ?? a.orgRef, b); }

  @Public() @SIGNED() @ApiOkResponse(OBJ) @Get('finance/plans/:id') @ApiOperation({ summary: 'Own plan: schedule and totals (money only)' })
  async plan(@Req() req: PassportPartnerReq, @Param('id') id: string) { this.on(); const a = await this.auth.authenticate(req); return this.issue.providerView(a.tenantOrgRef ?? a.orgRef, id); }

  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('finance/plans/:id/cancel') @HttpCode(200) @ApiOperation({ summary: 'Cancel a plan with no payments' })
  async cancel(@Req() req: PassportPartnerReq, @Param('id') id: string) { this.on(); const a = await this.auth.authenticate(req); return this.issue.cancel(a.tenantOrgRef ?? a.orgRef, id); }

  @Public() @SIGNED() @ApiOkResponse(OBJ) @Post('coverage') @HttpCode(200) @ApiOperation({ summary: 'Record coverage seen for the patient of a booking of this organisation (PROVIDER_RECORDED, never VERIFIED)' })
  async recordCoverage(@Req() req: PassportPartnerReq, @Body() b: RecordCoverageBody) { const a = await this.auth.authenticate(req); return this.cov.recordByProvider(a.tenantOrgRef ?? a.orgRef, b); }
}
