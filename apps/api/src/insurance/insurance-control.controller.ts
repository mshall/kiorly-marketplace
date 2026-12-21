import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OpsOnly } from '@kiorly/platform/common/auth';
import { InsuranceControlService } from './insurance-control.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const LIST = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } } as const;

/** Insurance Control Center (ops). Reads only; no credential values; flag-gated. */
@ApiTags('insurance-control')
@OpsOnly()
@Controller('admin/insurance-control')
export class InsuranceControlController {
  constructor(private readonly svc: InsuranceControlService) {}

  @Get('partners')
  @ApiOperation({ summary: 'Egypt partner discovery registry (honest lifecycle statuses)' })
  @ApiOkResponse(LIST)
  partners() {
    return this.svc.partners();
  }

  @Get('adapters')
  @ApiOperation({ summary: 'Registered insurance adapters and capability maps' })
  @ApiOkResponse(LIST)
  adapters() {
    return this.svc.adapters();
  }

  @Get('health')
  @ApiOperation({ summary: 'Integration health (no live partner calls)' })
  @ApiOkResponse(OBJ)
  health() {
    return this.svc.health();
  }
}
