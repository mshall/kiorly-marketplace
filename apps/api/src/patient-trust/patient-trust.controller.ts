import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsString, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '@kiorly/platform/common/auth';
import { cfg } from '@kiorly/platform/common/config';
import { notFound } from '@kiorly/platform/common/errors';
import { NOTICE_KINDS, NOTICE_PURPOSES, type PatientNoticeKind } from './patient-notice.catalogue';
import { PatientNoticeService } from './patient-notice.service';
import { TrustCenterService } from './trust-center.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
class PurposeBody { @IsBoolean() enabled!: boolean }
class DevSendBody { @IsIn([...NOTICE_KINDS]) kind!: PatientNoticeKind; @IsString() @MaxLength(64) refId!: string; @IsString() @MaxLength(80) eventKey!: string }

@ApiTags('patient-trust')
@Controller()
export class PatientTrustController {
  constructor(private readonly trust: TrustCenterService, private readonly notices: PatientNoticeService) {}

  @Public() @Get('trust-center') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'V7-I Patient Trust Center: plain-language statements verified against this deployment (route exists, flag on, hosting region known); anything unverified or awaiting legal review is not stated as a fact' })
  center(@Query('lang') lang = 'en') { return this.trust.build(lang); }

  @Get('me/notice-preferences') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-I per-purpose notice choices (account notices cannot be turned off; area availability is opt-in)' })
  prefs(@CurrentUser() u: AuthUser) { return this.notices.preferences(u.sub); }
  @Put('me/notice-preferences/:purpose') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-I turn one notice purpose on or off; applies to messages already queued (checked again just before delivery)' })
  setPref(@CurrentUser() u: AuthUser, @Param('purpose') purpose: string, @Body() b: PurposeBody) { return this.notices.setPreference(u.sub, purpose, b.enabled); }

  @Post('me/notices/:id/open') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V7-I open the record a notice points at, after sign-in; refused when the grant or permission has changed' })
  open(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.notices.resolve(u.sub, id); }

  @Post('dev/patient-notices/send') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'DEV/TEST only (404 elsewhere): queue one notice to yourself through the real notice path and the test sinks' })
  devSend(@CurrentUser() u: AuthUser, @Body() b: DevSendBody) {
    if (!cfg().devRoutesEnabled) throw notFound('NOT_FOUND', 'Not found');
    return this.notices.send(u.sub, b.kind, { refId: b.refId, eventKey: b.eventKey });
  }
  /** purposes for clients that render the list before the first response */
  static readonly PURPOSES = NOTICE_PURPOSES;
}
