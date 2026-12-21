import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles, StepUp } from '@kiorly/platform/common/auth';
import { CATEGORY_CODES, type Category, LANES } from './care-hub.core';
import { CareHubService } from './care-hub.service';
import { CareLoopService } from './care-loop.service';
import { ResolutionService } from './resolution.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const LIST = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } } as const;
const STAFF = ['support', 'finance', 'ops_admin', 'super_admin'];

export class OpenCaseBody {
  @IsIn(CATEGORY_CODES) category!: Category;
  @IsString() @MinLength(10) @MaxLength(2000) summary!: string;
  @IsOptional() @IsString() @MaxLength(40) subjectKind?: string;
  @IsOptional() @IsString() @MaxLength(80) subjectRef?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9-]{8,64}$/) requestKey?: string;
}
export class CaseCommentBody { @IsString() @MinLength(1) @MaxLength(2000) note!: string }
export class CaseVerifyBody { @IsBoolean() confirmed!: boolean; @IsOptional() @IsString() @MaxLength(1000) note?: string }
export class CaseVersionBody { @IsInt() @Min(0) version!: number }
export class CaseNoteBody extends CaseCommentBody { @IsOptional() @IsBoolean() patientVisible?: boolean }
export class CaseEvidenceBody {
  @IsIn(['BOOKING', 'PAYMENT', 'PROVIDER_REPLY', 'SYSTEM_LOG', 'DOCUMENT', 'CALL_NOTE']) kind!: string;
  @IsString() @MinLength(3) @MaxLength(200) ref!: string;
  @IsOptional() @IsString() @Matches(/^[a-f0-9]{64}$/) sha256?: string;
}
export class CaseProposeBody extends CaseVersionBody { @IsString() @MinLength(10) @MaxLength(2000) outcome!: string }
export class CaseDecisionBody extends CaseVersionBody { @IsIn(['APPROVE', 'REJECT']) decision!: 'APPROVE' | 'REJECT'; @IsOptional() @IsString() @MaxLength(1000) note?: string }
export class ReminderBody {
  @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(6) @IsString({ each: true }) times!: string[];
  @IsString() @MaxLength(10) startsOn!: string;
  @IsOptional() @IsString() @MaxLength(10) endsOn?: string;
  @IsOptional() @IsString() @MaxLength(64) dependantId?: string;
}
export class NavigatorBody { @IsString() @MinLength(2) @MaxLength(300) text!: string }

@ApiTags('care-hub')
@Controller('me')
export class CareHubPatientController {
  constructor(private readonly hub: CareHubService, private readonly loops: CareLoopService, private readonly cases: ResolutionService) {}
  @Get('care/loops') @ApiOkResponse(LIST) @ApiOperation({ summary: 'Care steps still open on my records (kiorly.patient_care_hub); never sends a message' })
  myLoops(@CurrentUser() u: AuthUser) { return this.loops.mine(u.sub); }
  @Get('care/calendar') @ApiOkResponse(OBJ) calendar(@CurrentUser() u: AuthUser, @Query('from') from?: string, @Query('to') to?: string) { return this.hub.calendar(u.sub, { from, to }); }
  @Get('care/expenses') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Payments and refunds made through Kiorly only' })
  expenses(@CurrentUser() u: AuthUser) { return this.hub.expenses(u.sub); }
  @Get('care/medicine-reminders') @ApiOkResponse(LIST) reminders(@CurrentUser() u: AuthUser) { return this.hub.reminders(u.sub); }
  @Post('care/medicine-reminders') @ApiOkResponse(OBJ) addReminder(@CurrentUser() u: AuthUser, @Body() b: ReminderBody) { return this.hub.addReminder(u.sub, b); }
  @Delete('care/medicine-reminders/:id') @ApiOkResponse(OBJ) stopReminder(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.hub.stopReminder(u.sub, id); }
  @Post('care/navigator') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Fixed-rule guide to the right screen (no AI, no clinical advice; text not stored)' })
  navigate(@Body() b: NavigatorBody) { return this.hub.navigate(b.text); }

  @Get('resolution/cases') @ApiOkResponse(LIST) myCases(@CurrentUser() u: AuthUser) { return this.cases.mine(u.sub); }
  @Post('resolution/cases') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Open a case; the server decides lane, severity and deadlines (kiorly.resolution_center)' })
  open(@CurrentUser() u: AuthUser, @Body() b: OpenCaseBody) { return this.cases.open(u.sub, b); }
  @Get('resolution/cases/:id') @ApiOkResponse(OBJ) one(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.cases.mineOne(u.sub, id); }
  @Post('resolution/cases/:id/comment') @HttpCode(200) @ApiOkResponse(OBJ) comment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: CaseCommentBody) { return this.cases.comment(u.sub, id, b.note); }
  @Post('resolution/cases/:id/verify') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Confirm the outcome happened, or reopen' })
  verify(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: CaseVerifyBody) { return this.cases.verify(u.sub, id, b); }
}

@ApiTags('ops')
@Roles(...STAFF)
@Controller('admin/resolution')
export class ResolutionOpsController {
  constructor(private readonly cases: ResolutionService, private readonly loops: CareLoopService) {}
  @Get('cases') @ApiOkResponse(LIST) @ApiOperation({ summary: `Queue by deadline, only the lanes of the role (${LANES.join(', ')})` })
  queue(@CurrentUser() u: AuthUser, @Query('status') status?: string, @Query('lane') lane?: string) { return this.cases.queue(u, { status, lane }); }
  @Get('cases/:id') @ApiOkResponse(OBJ) detail(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.cases.detail(u, id); }
  @Post('cases/:id/take') @HttpCode(200) @ApiOkResponse(OBJ) take(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: CaseVersionBody) { return this.cases.take(u, id, b.version); }
  @Post('cases/:id/notes') @HttpCode(200) @ApiOkResponse(OBJ) note(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: CaseNoteBody) { return this.cases.note(u, id, b); }
  @Post('cases/:id/evidence') @ApiOkResponse(OBJ) evidence(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: CaseEvidenceBody) { return this.cases.addEvidence(u, id, b); }
  @Post('cases/:id/propose') @HttpCode(200) @ApiOkResponse(OBJ) propose(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: CaseProposeBody) { return this.cases.propose(u, id, b); }
  @Post('cases/:id/decision') @HttpCode(200) @StepUp() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Second person approves or rejects (step-up)' })
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: CaseDecisionBody) { return this.cases.decide(u, id, b); }
  @Get('care-loops') @Roles('ops_admin', 'super_admin') @ApiOkResponse(LIST) open() { return this.loops.opsOpen(); }
  @Post('care-loops/scan') @HttpCode(200) @Roles('ops_admin', 'super_admin') @ApiOkResponse(OBJ) scan() { return this.loops.scanAll(); }
}
