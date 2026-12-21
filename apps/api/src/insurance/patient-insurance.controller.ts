import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { PatientInsuranceService } from './patient-insurance.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const LIST = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } } as const;

class MembershipBody {
  @IsString() @MaxLength(120) insurerName!: string;
  @IsOptional() @IsString() @MaxLength(120) administratorName?: string;
  @IsOptional() @IsString() @MaxLength(120) planName?: string;
  @IsOptional() @IsString() @MaxLength(120) networkName?: string;
  @IsOptional() @IsString() @MaxLength(64) memberNumber?: string;
  @IsOptional() @IsString() @MaxLength(64) policyRef?: string;
  @IsOptional() @IsString() @MaxLength(16) relationship?: string;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
  @IsOptional() @IsString() validFrom?: string;
  @IsOptional() @IsString() validUntil?: string;
}

@ApiTags('patient-insurance')
@Controller('me/insurance')
export class PatientInsuranceController {
  constructor(private readonly svc: PatientInsuranceService) {}

  @Get('memberships')
  @ApiOperation({ summary: 'List active insurance memberships for the signed-in patient' })
  @ApiOkResponse(LIST)
  list(@CurrentUser() u: AuthUser) {
    return this.svc.list(u.sub);
  }

  @Post('memberships')
  @ApiOperation({ summary: 'Add a patient-declared insurance membership (last4+hash only)' })
  @ApiOkResponse(OBJ)
  add(@CurrentUser() u: AuthUser, @Body() body: MembershipBody) {
    return this.svc.add(u.sub, body);
  }

  @Delete('memberships/:id')
  @ApiOperation({ summary: 'End (soft-deactivate) a membership' })
  @ApiOkResponse(OBJ)
  end(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.end(u.sub, id);
  }

  @Get('providers')
  @ApiOperation({ summary: 'Fixture discovery: providers declaring an insurer brand (not coverage)' })
  @ApiOkResponse(LIST)
  providers(@CurrentUser() _u: AuthUser, @Query('insurer') insurer = '') {
    return this.svc.searchProvidersAccepting(insurer);
  }
}
