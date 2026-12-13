import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles, SUPER_ADMIN_ROLES, type AuthUser } from '../common/auth';
import { ApiError } from '../common/errors';
import { parseExecutiveQuery } from './executive-dashboard';
import { ExecutiveDashboardService } from './executive-dashboard.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };

@ApiTags('internal back office')
@ApiBearerAuth()
@Controller('admin/internal/control-center')
export class ExecutiveDashboardController {
  constructor(private readonly svc: ExecutiveDashboardService) {}

  @Roles(...SUPER_ADMIN_ROLES, 'ops_admin', 'finance', 'support', 'growth_admin', 'marketing', 'sales', 'legal', 'hr',
    'kiorly_admin', 'kiorly_ops', 'kiorly_marketing', 'kiorly_sales', 'kiorly_finance', 'kiorly_legal', 'kiorly_hr', 'kiorly_support', 'pricing_publisher')
  @Get('executive')
  @ApiOkResponse(OBJ)
  @ApiOperation({
    summary:
      'Control Center executive dashboard: privacy-preserving aggregates (patients/providers/orgs, bookings rates, marketplace GBV + commission, business commission claims). Subscription MRR/ARR marked unavailable when no local billing SoR. Filters period, product, market from server-authorized scopes — never invents missing sources. GLOBAL workspace.',
  })
  overview(@CurrentUser() u: AuthUser, @Query() q: Record<string, unknown>) {
    const parsed = parseExecutiveQuery(q ?? {}, u.roles, process.env, u.assignments);
    if (!parsed.ok) throw new ApiError(parsed.status, parsed.code, parsed.message, parsed.extra ?? {});
    return this.svc.overview(u, parsed.value);
  }
}
