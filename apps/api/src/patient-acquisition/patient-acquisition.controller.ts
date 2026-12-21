import { Body, Controller, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public } from '@kiorly/platform/common/auth';
import { forbidden } from '@kiorly/platform/common/errors';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { PATIENT_ACQUISITION_ACTIVATION_FLAG, PatientAcquisitionService } from './patient-acquisition.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

class ActivationRedeemBody {
  /** Redeem for a family member you are the recorded guardian of; omit to redeem for yourself. */
  @IsOptional() @IsString() @MaxLength(64) dependantId?: string;
}

class ActivationRevokeBody {
  @IsString() @MaxLength(128) jti!: string;
  @IsOptional() @IsString() @MaxLength(64) reason?: string;
}

/**
 * ADR-110 patient marketplace activation (public token = key for landing view only).
 * Gated by launch-locked `kiorly.patient_acquisition_activation` (OFF → 403 FEATURE_DISABLED).
 *
 * Final-closure W1: redeem-preview is authenticated and ignores client auth/consent claims.
 */
@ApiTags('patient-acquisition')
@Controller('patient-acquisition')
@RequiresFlag(PATIENT_ACQUISITION_ACTIVATION_FLAG)
export class PatientAcquisitionController {
  constructor(private readonly svc: PatientAcquisitionService) {}

  @Public()
  @Get('activate/:token')
  @ApiOperation({ summary: 'PHI-free activation landing payload for a signed claim token (presentation only)' })
  @ApiOkResponse(OBJ)
  view(@Param('token') token: string) {
    return this.svc.view(token);
  }

  @Post('activate/:token/redeem-preview')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Decide CREATE_ACCOUNT vs LINK_EXISTING from server identity + consent + ActivationRedemption ledger (no client trust body; does not write ledger)',
  })
  @ApiOkResponse(OBJ)
  redeem(@Param('token') token: string, @CurrentUser() user: AuthUser, @Body() body: ActivationRedeemBody) {
    return this.svc.redeemPreview(token, user, body?.dependantId ?? null);
  }

  @Post('activate/:token/redeem')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Confirm activation: CAS-insert ActivationRedemption by jti (verified link / redeem intent). Does not create Passport accounts.',
  })
  @ApiOkResponse(OBJ)
  redeemConfirm(@Param('token') token: string, @CurrentUser() user: AuthUser, @Body() body: ActivationRedeemBody) {
    return this.svc.redeemConfirm(token, user, body?.dependantId ?? null);
  }

  @Get('redemptions/mine')
  @ApiOperation({ summary: 'Your own activation links (no clinical data)' })
  @ApiOkResponse(OBJ)
  mine(@CurrentUser() user: AuthUser) {
    return this.svc.listMine(user.sub);
  }

  @Post('redemptions/:id/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Withdraw one of your own activation links' })
  @ApiOkResponse(OBJ)
  revokeMine(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.svc.revokeMine(id, user.sub);
  }

  /**
   * Provider-originated revoke of a minted jti (invite cancel / decline).
   * `x-kiorly-revoke-signature` = HMAC-SHA256(claim secret, `acq-revoke:v1:<jti>`); the secret itself is never sent.
   * Does not grant clinical access; blocks further redeemConfirm only.
   */
  @Public()
  @Post('revoke-jti')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke a minted activation jti after provider cancel (partner-signed)' })
  @ApiOkResponse(OBJ)
  revokeJti(@Body() body: ActivationRevokeBody, @Headers('x-kiorly-revoke-signature') signature?: string) {
    const jti = String(body?.jti ?? '').trim();
    if (!jti) throw forbidden('INVALID_JTI', 'jti is required');
    this.svc.assertRevokeSignature(jti, signature);
    return this.svc.revokeJti(jti, body.reason ?? 'INVITE_CANCELLED');
  }
}
