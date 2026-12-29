import { Prisma } from '@kiorly/prisma-client';
import { ApiError } from '@kiorly/platform/common/errors';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { ReconcileCheck } from './reward-reconcile.job';

/**
 * Q-239 (coordinator ruling Q-118 D-3 option (b)): RC-4 of the reward reconciliation once Pay is a separate owner. `rewardMinor` and the `REFUNDED` status live only on
 * `PaymentIntent` (db PLATFORM, pay ledger set), so the reward-bearing payments come from the Pay owner (`payReads.listRewardBearing`, period-bounded, paged) and the RESTORED
 * lot sums stay on this database. Same predicate as the in-process SQL: restored credit above the credit paid, or a REFUNDED payment whose restored credit differs.
 *
 * Switched by `GROWTH_REWARD_RC4_OWNER_SOURCE` (PROPOSAL name), default OFF: OFF answers 403 FEATURE_DISABLED { key, scope: 'env' } and RewardReconcileJob keeps its SQL.
 * Fail closed: an absent, failing or malformed owner, a run past RC4_MAX_PAGES, or failing local sums answer ok:false with the reason as the only sample; never a pass.
 * Read only: nothing is written here, so no idempotency key, ledger entry or event applies. Integer minor units throughout.
 */
export const REWARD_RC4_OWNER_ENV = 'GROWTH_REWARD_RC4_OWNER_SOURCE';
export const RC4_MAX_PERIOD_DAYS = 366;
export const RC4_PAGE_LIMIT = 500;
export const RC4_MAX_PAGES = 200;
export const RC4_ID_CHUNK = 200;
/** The legacy RC-4 name plus a source suffix, so a run shows which source judged it. Consumers match on `id: 'RC-4'`, never on this name. */
const RC4_NAME = 'refund allocation: restored credit within credit paid, exact on a full refund (Pay owner source)';

export interface RewardBearingPayment { id: string; status: string; rewardMinor: number }
export interface RewardBearingReads {
  listRewardBearing(i: { from: string; to: string; limit?: number; after?: string }): Promise<{ items: RewardBearingPayment[]; nextAfter: string | null }>;
}
export type RestoredSums = (paymentIds: string[]) => Promise<Map<string, number>>;
export interface Rc4OwnerDeps { env: Record<string, string | undefined>; owner?: RewardBearingReads | null; restoredSums: RestoredSums }

type FailReason = 'OWNER_UNAVAILABLE' | 'OWNER_MALFORMED' | 'OWNER_PAGE_CAP' | 'LOCAL_SUMS_UNAVAILABLE' | 'LOCAL_SUMS_MALFORMED';
const failed = (reason: FailReason): ReconcileCheck => ({ id: 'RC-4', name: RC4_NAME, ok: false, count: 1, sample: [reason] });

export function rc4OwnerSourceOn(env: Record<string, string | undefined>): boolean {
  return (env[REWARD_RC4_OWNER_ENV] ?? '').trim().toLowerCase() === 'true';
}

function rc4Period(p: unknown): { from: string; to: string } {
  const { from, to } = (p ?? {}) as { from?: unknown; to?: unknown };
  if (typeof from !== 'string' || !from || typeof to !== 'string' || !to) throw new ApiError(400, 'RC4_PERIOD_REQUIRED', 'from and to are required');
  const f = Date.parse(from);
  const t = Date.parse(to);
  if (Number.isNaN(f) || Number.isNaN(t) || t <= f) throw new ApiError(400, 'RC4_PERIOD_INVALID', 'from and to must be dates with to after from');
  if (t - f > RC4_MAX_PERIOD_DAYS * 86_400_000) throw new ApiError(400, 'RC4_PERIOD_TOO_LONG', `At most ${RC4_MAX_PERIOD_DAYS} days`);
  return { from: new Date(f).toISOString(), to: new Date(t).toISOString() };
}

const wellFormedPage = (page: unknown, seen: Set<string>): page is { items: RewardBearingPayment[]; nextAfter: string | null } => {
  const { items, nextAfter } = (page ?? {}) as { items?: unknown; nextAfter?: unknown };
  if (!Array.isArray(items) || items.length > RC4_PAGE_LIMIT) return false;
  if (nextAfter !== null && (typeof nextAfter !== 'string' || !nextAfter)) return false;
  for (const x of items as Array<Partial<RewardBearingPayment> | null>) {
    if (!x || typeof x.id !== 'string' || !x.id || seen.has(x.id)) return false;
    if (typeof x.status !== 'string' || !x.status) return false; // any status the owner holds (AUTHORIZED, VOIDED, PROCESSING, UNKNOWN...): the legacy SQL has no status list, only REFUNDED is special
    if (typeof x.rewardMinor !== 'number' || !Number.isSafeInteger(x.rewardMinor) || x.rewardMinor <= 0) return false;
    seen.add(x.id);
  }
  return true;
};

/** The RC-4 predicate over owner facts and local sums, in owner order. Pure. */
export function rc4Breaches(payments: RewardBearingPayment[], restored: Map<string, number>): string[] {
  return payments.filter((p) => {
    const s = restored.get(p.id) ?? 0;
    return s > p.rewardMinor || (p.status === 'REFUNDED' && s !== p.rewardMinor);
  }).map((p) => p.id);
}

export async function checkRc4ViaOwner(deps: Rc4OwnerDeps, period: { from: string; to: string }): Promise<ReconcileCheck> {
  if (!rc4OwnerSourceOn(deps.env)) throw new ApiError(403, 'FEATURE_DISABLED', `RC-4 from the Pay owner is off (set ${REWARD_RC4_OWNER_ENV}=true to enable)`, { key: REWARD_RC4_OWNER_ENV, scope: 'env' });
  const { from, to } = rc4Period(period);
  if (!deps.owner) return failed('OWNER_UNAVAILABLE');
  const payments: RewardBearingPayment[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  for (let page = 0; ; page++) {
    if (page === RC4_MAX_PAGES) return failed('OWNER_PAGE_CAP');
    let answer: unknown;
    try { answer = await deps.owner.listRewardBearing({ from, to, limit: RC4_PAGE_LIMIT, ...(after ? { after } : {}) }); } catch { return failed('OWNER_UNAVAILABLE'); }
    if (!wellFormedPage(answer, seen)) return failed('OWNER_MALFORMED');
    payments.push(...answer.items.map((x) => ({ id: x.id, status: x.status, rewardMinor: x.rewardMinor })));
    if (answer.nextAfter === null) break;
    after = answer.nextAfter;
  }
  const restored = new Map<string, number>();
  for (let i = 0; i < payments.length; i += RC4_ID_CHUNK) {
    const ids = payments.slice(i, i + RC4_ID_CHUNK).map((p) => p.id);
    let sums: Map<string, number>;
    try { sums = await deps.restoredSums(ids); } catch { return failed('LOCAL_SUMS_UNAVAILABLE'); }
    for (const id of ids) {
      const v = sums instanceof Map ? sums.get(id) : undefined;
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return failed('LOCAL_SUMS_MALFORMED');
      restored.set(id, v);
    }
  }
  const bad = rc4Breaches(payments, restored);
  return { id: 'RC-4', name: RC4_NAME, ok: bad.length === 0, count: bad.length, sample: bad.slice(0, 10) };
}

/** RESTORED lot sums per payment from this database's RewardLot, with the in-process RC-4 match (`reasonCode LIKE 'RESTORED:' || id || '%'`). At most RC4_ID_CHUNK ids per call. */
export function restoredSumsFromLots(prisma: Pick<PrismaService, '$queryRaw'>): RestoredSums {
  return async (paymentIds) => {
    if (paymentIds.length > RC4_ID_CHUNK) throw new Error(`At most ${RC4_ID_CHUNK} payment ids per call`);
    if (!paymentIds.length) return new Map();
    const rows = await prisma.$queryRaw<{ id: string; s: bigint }[]>(Prisma.sql`
      SELECT p."id" AS id, COALESCE(SUM(l."amountMinor"), 0)::bigint AS s FROM unnest(${paymentIds}::text[]) AS p("id")
      LEFT JOIN "RewardLot" l ON l."kind" = 'RESTORED' AND l."reasonCode" LIKE 'RESTORED:' || p."id" || '%' GROUP BY p."id"`);
    return new Map(rows.map((r) => [r.id, Number(r.s)]));
  };
}
