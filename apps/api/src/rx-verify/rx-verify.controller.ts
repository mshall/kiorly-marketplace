import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public } from '@kiorly/platform/common/auth';
import { VERIFY_HEADERS } from './rx-verify.core';
import { RxVerifyService, type VerifyOutcome } from './rx-verify.service';

type Res = { setHeader(k: string, v: string): void; status(c: number): unknown };
function send(res: Res, out: VerifyOutcome<unknown>) {
  for (const [k, v] of Object.entries(VERIFY_HEADERS)) res.setHeader(k, v);
  if (!out.found) res.status(404);
  return out.body;
}
const pharm = (p: unknown) => (typeof p === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(p) ? p : undefined);

/**
 * Host-agnostic verification routes. Public hosts (kiorly.com/verify/prescription/{token}, decision X-22) reverse-proxy or rewrite to these paths; the
 * gateway does not know the host. Every answer carries the no-index / no-referrer / no-store headers; every miss is the same 404 body.
 */
@ApiTags('rx-verify')
@ApiExcludeController()
@Controller('verify/prescription')
export class RxVerifyController {
  constructor(private readonly svc: RxVerifyService) {}

  @Public() @Get(':token')
  async publicLevel(@Param('token') token: string, @Query('p') p: string | undefined, @Req() req: { ip?: string }, @Res({ passthrough: true }) res: Res) {
    return send(res, await this.svc.verifyPublic(token, { ip: req.ip, pharmacyId: pharm(p) }));
  }

  /** Authenticated professional level: professional role + the patient's PRESCRIPTIONS consent. */
  @Get(':token/professional')
  async professionalLevel(@CurrentUser() u: AuthUser, @Param('token') token: string, @Query('p') p: string | undefined, @Req() req: { ip?: string }, @Res({ passthrough: true }) res: Res) {
    return send(res, await this.svc.verifyProfessional(token, u, { ip: req.ip, pharmacyId: pharm(p) }));
  }
}
