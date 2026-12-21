import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_DIRECTORY_READS, type ProviderDirectoryReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { ApiError, badRequest } from '@kiorly/platform/common/errors';
import { PgRateLimiter, SlidingWindowLimiter, type RateLimiter } from '@kiorly/platform/common/rate-limit';
import { encryptField } from '@kiorly/platform/common/crypto';
import { ipHashOf } from '@kiorly/platform/common/privacy-hash';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { InterestError } from './launch-interest';
import { aggregateDemand, cleanPreferences, type PrefsInput } from './interest-preferences';

/** The optional second step after a launch sign-up. It stores coarse preferences on the existing consent row and never touches any marketing consent. */
@Injectable()
export class InterestPreferencesService {
  private readonly limiter: RateLimiter;
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_DIRECTORY_READS) private readonly providerReads: ProviderDirectoryReads) {
    this.limiter = process.env.RATE_LIMIT_STORE === 'memory' ? new SlidingWindowLimiter() : new PgRateLimiter(prisma as never);
  }

  async save(input: PrefsInput, ip?: string) {
    const lim = await this.limiter.hit(`launch-prefs:${ipHashOf(ip)}`, 20, 3_600_000);
    if (!lim.ok) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec: lim.retryAfterSec });
    const token = typeof input.token === 'string' ? input.token : '';
    const row = token.length >= 16 ? await this.prisma.launchInterest.findUnique({ where: { withdrawToken: token } }) : null;
    let c;
    try { c = cleanPreferences(input, (row?.contactKind as 'PHONE' | 'EMAIL' | undefined) ?? 'PHONE'); } catch (e) { if (e instanceof InterestError) throw badRequest(e.code, e.message); throw e; }
    if (!row || row.withdrawnAt) return { status: 'NOT_ACTIVE' as const }; // unknown and withdrawn tokens answer alike
    await this.prisma.launchInterest.update({ where: { id: row.id }, data: {
      region: c.region, district: c.district ?? row.district, prefService: c.service, preferredChannel: c.channel,
      ...(c.alt ? { altContactKind: c.alt.kind, altContactEnc: encryptField(c.alt.value) } : {}), prefsAt: new Date(),
    } });
    return { status: 'SAVED' as const };
  }

  /** Ops: aggregated demand by region and service against verified supply. Groups under the threshold are folded and withheld. */
  async demand(market: string) {
    const cc = market.toUpperCase();
    const [rows, supply] = await Promise.all([
      this.prisma.launchInterest.groupBy({ by: ['region', 'district', 'service', 'prefService'], where: { market: cc, kind: 'LAUNCH', withdrawnAt: null, region: { not: null } }, _count: { _all: true } }),
      this.providerReads.groupBy({ by: ['governorate'], where: { market: cc, status: 'LIVE', governorate: { not: null } }, _count: { _all: true } }),
    ]);
    const supplyBy: Record<string, number> = {};
    for (const s of supply) { const k = (s.governorate ?? '').trim().toLowerCase().replace(/\s+/g, '-'); if (k) supplyBy[k] = (supplyBy[k] ?? 0) + s._count._all; }
    return aggregateDemand(rows.map((r) => ({ region: r.region, district: r.district, service: r.prefService ?? r.service, waiting: r._count._all })), supplyBy);
  }
}
