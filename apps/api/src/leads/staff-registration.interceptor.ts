import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { LeadsService } from './leads.service';

/**
 * A console user enters the round-robin on their FIRST authenticated request to the API (founder decision 28 Nov 2026), not only after opening the join requests page.
 * Runs after the auth guard, so only a verified token with a console role (ops_admin, super_admin, kiorly_ops, kiorly_admin) counts. The registration is throttled per process
 * (5 minutes) and never throws or delays a request by more than one upsert; it also keeps the "active within N days" clock of the rotation fresh.
 */
@Injectable()
export class StaffRegistrationInterceptor implements NestInterceptor {
  constructor(private readonly leads: LeadsService) {}
  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (ctx.getType() === 'http') {
      const u = ctx.switchToHttp().getRequest<{ user?: AuthUser }>().user;
      if (u?.sub) await this.leads.registerStaff(u);
    }
    return next.handle();
  }
}
