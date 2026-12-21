import { Body, Controller, Get, HttpCode, Param, Put } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsString, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { RxChoiceService } from './rx-choice.service';

class ChooseBody {
  @IsString() @MinLength(1) @MaxLength(100) partnerId!: string;
  @IsString() @MinLength(1) @MaxLength(100) pharmacyId!: string;
  /** The patient saw and confirmed the "what is shared" dialog. Required: the server refuses to send a prescription without it. */
  @IsBoolean() acknowledgedShare!: boolean;
}

/** eRx P2-5 patient endpoints (owner only): which pharmacies can receive this prescription, who has it now, choose or change. Excluded from the shared OpenAPI file (see the relay note). */
@ApiTags('records')
@ApiExcludeController()
@Controller('me/prescriptions')
export class RxChoiceController {
  constructor(private readonly svc: RxChoiceService) {}

  @Get(':id/pharmacy') @RequiresFlag('kiorly.pharmacy_orders') view(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.view(u.sub, id); }
  @Put(':id/pharmacy') @HttpCode(200) @RequiresFlag('kiorly.pharmacy_orders') choose(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ChooseBody) { return this.svc.choose(u.sub, id, { partnerId: b.partnerId, pharmacyId: b.pharmacyId, acknowledgedShare: b.acknowledgedShare }); }
}
