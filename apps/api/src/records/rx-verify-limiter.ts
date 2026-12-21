import { Injectable } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { ApiError } from '@kiorly/platform/common/errors';
import { PgRateLimiter, SlidingWindowLimiter, type RateLimiter } from '@kiorly/platform/common/rate-limit';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * eRx P0-4 (E-27): the public Rx verify route is the one unauthenticated door to prescription status, so it is throttled three ways: per client IP, per
 * token subject (the record id inside the token, so one stolen QR cannot be hammered from many IPs) and per IP on FAILED lookups (enumeration/brute force).
 * Counters live in the shared Postgres limiter (RateLimitBucket), the same one the widget uses; only keyed hashes are stored, never an IP or a token.
 */
@Injectable()
export class RxVerifyLimiter {
  readonly limiter: RateLimiter;
  constructor(prisma: PrismaService) { this.limiter = process.env.RATE_LIMIT_STORE === 'memory' ? new SlidingWindowLimiter() : new PgRateLimiter(prisma as never); }

  private deny(retryAfterSec: number): never { throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec }); }
  /** Counts one request for the IP and, when the token parsed, for its subject; refuses with 429 when either bucket is full. */
  async admit(ipHash: string, subject: string | null): Promise<void> {
    const c = cfg();
    const f = await this.limiter.blocked(`rxv:fail:${ipHash}`, c.rxVerifyFailPerIp10Min, 600_000);
    if (!f.ok) this.deny(f.retryAfterSec);
    const a = await this.limiter.hit(`rxv:ip:${ipHash}`, c.rxVerifyIpPerMin, 60_000);
    if (!a.ok) this.deny(a.retryAfterSec);
    if (subject) { const b = await this.limiter.hit(`rxv:sub:${subject}`, c.rxVerifyTokenPerMin, 60_000); if (!b.ok) this.deny(b.retryAfterSec); }
  }
  /** A lookup that found nothing valid counts against the IP's failure budget (a refused hit is not counted, so a blocked client stays blocked until the window ends). */
  async failed(ipHash: string): Promise<void> { await this.limiter.hit(`rxv:fail:${ipHash}`, cfg().rxVerifyFailPerIp10Min, 600_000); }
}
