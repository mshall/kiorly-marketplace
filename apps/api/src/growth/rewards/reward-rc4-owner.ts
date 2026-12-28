import type { ReconcileCheck } from './reward-reconcile.job';

/** Q-239 (ruling Q-118 D-3 option (b)): RED FIRST stub, implemented in the next commit. */
export const REWARD_RC4_OWNER_ENV = 'GROWTH_REWARD_RC4_OWNER_SOURCE';
export const RC4_MAX_PERIOD_DAYS = 366;
export const RC4_PAGE_LIMIT = 500;
export const RC4_MAX_PAGES = 200;
export const RC4_ID_CHUNK = 200;

export interface RewardBearingPayment { id: string; status: string; rewardMinor: number }
export interface RewardBearingReads {
  listRewardBearing(i: { from: string; to: string; limit?: number; after?: string }): Promise<{ items: RewardBearingPayment[]; nextAfter: string | null }>;
}
export type RestoredSums = (paymentIds: string[]) => Promise<Map<string, number>>;
export interface Rc4OwnerDeps { env: Record<string, string | undefined>; owner?: RewardBearingReads | null; restoredSums: RestoredSums }

export function rc4OwnerSourceOn(_env: Record<string, string | undefined>): boolean { throw new Error('NOT_IMPLEMENTED'); }
export function rc4Breaches(_payments: RewardBearingPayment[], _restored: Map<string, number>): string[] { throw new Error('NOT_IMPLEMENTED'); }
export async function checkRc4ViaOwner(_deps: Rc4OwnerDeps, _period: { from: string; to: string }): Promise<ReconcileCheck> { throw new Error('NOT_IMPLEMENTED'); }
