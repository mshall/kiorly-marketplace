import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PortRegistry } from '@kiorly/platform/service-ports/service-ports-public';
import { patientMarketSignal } from './patient-market-signal';

/**
 * W573 (26 Dec 2026), the Marketplace half of the provider PR "first-time patient market" (AH-C2 F2 follow-up). `POST /bookings` is served by the provider directly, so a brand-new patient has no
 * provider-side profile row and the HTTP route cannot carry the market. The provider asks the identity owner (this service) over the EXISTING signed read `patient-identity.resolveSubject` and
 * uses the `market` in the answer. This wrapper adds that one additive field to the shared handler's answer, only for a subject that exists: `{ exists: true, sub, locale, profileComplete, market }`.
 * The value is the owner's own profile market through `patientMarketSignal` (exact two-letter code, never a default: an unknown market is NOT stated, the provider then refuses), and honours the same
 * switch `KIORLY_BOOKING_SEND_PATIENT_MARKET=false` (states nothing = the previous answer). Wrapped at application bootstrap (after every module init registered the shared handler), once; an older
 * provider ignores the extra field. Follow-up upstream: move the field into the shared handler in @kiorly/platform and delete this wrapper.
 */
export const WRAPPED = Symbol.for('kiorly.patient-identity.market-wrapped');

@Injectable()
export class PatientIdentityMarketHandler implements OnApplicationBootstrap {
  constructor(private readonly registry: PortRegistry, private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    if (!this.registry.has('patient-identity', 'resolveSubject')) return;
    const base = this.registry.get('patient-identity', 'resolveSubject') as ((i: unknown, c: never) => Promise<unknown>) & { [WRAPPED]?: true };
    if (base[WRAPPED]) return;
    const wrapped = async (i: { sub?: unknown } | undefined, ctx: never) => {
      const r = (await base(i, ctx)) as { exists?: boolean; sub?: unknown } | null;
      if (!r || r.exists !== true || typeof r.sub !== 'string') return r;
      const { patientMarket } = await patientMarketSignal(this.prisma, r.sub);
      return patientMarket ? { ...r, market: patientMarket } : r;
    };
    (wrapped as unknown as { [WRAPPED]?: true })[WRAPPED] = true;
    this.registry.register('patient-identity', 'resolveSubject', wrapped as never);
  }
}
