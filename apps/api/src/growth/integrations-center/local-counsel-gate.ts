import { Injectable } from '@nestjs/common';
import { badRequest } from '@kiorly/platform/common/errors';
import type { CounselGatePort } from '@kiorly/platform/common/counsel-gate-port';
import { COUNSEL_KIND, PAYOUT_ROUTES, gateDecision, parseCounsel, type CounselSignoff, type GateReason } from '@kiorly/platform/commissions/commission-policy-public';
import { GrowthConfigService } from '../config/growth-config.service';

/** Collection modes of the commission module, pinned to the library list by `local-counsel-gate.unit.spec.ts` (the list is not in the library's public file). */
export const LOCAL_COLLECTION_MODES = ['NET_FROM_PAYOUT', 'AUTO_CHARGE_SAVED_METHOD', 'INVOICE_AND_COLLECT'] as const;
/** Reason returned on every gate when the counsel record cannot be read: fail closed, never "allowed". */
export const COUNSEL_STATE_UNAVAILABLE: GateReason = 'COUNSEL_STATE_UNAVAILABLE'; // typed by the library's `GateReason` (0.42.0+), so a rename there breaks the build here
/** Status shown when the record cannot be read. Distinct from the `NOT_REVIEWED` default, which would read as a counsel decision; same word as the library's `providerFacing` (0.43.0+: `counsel.status` is `UNAVAILABLE` when either record is unreadable). */
export const COUNSEL_STATUS_UNAVAILABLE = 'UNAVAILABLE';

type State = Awaited<ReturnType<CounselGatePort['state']>>;

/**
 * P12-21: Marketplace-local provider of COUNSEL_GATE_PORT for the Integrations Control Center. It reads only `GrowthConfigVersion` (Marketplace-owned) through `GrowthConfigService`
 * and applies the pure `gateDecision`, so the counsel block survives the unmount of the commissions module. Display only: it never opens a rail. It returns status, reviewedOn,
 * gate booleans and reason codes, never the reviewer, document id, conditions, approved lists or history. No counsel value or wording is defined here (class F, set only through maker-checker).
 */
@Injectable()
export class LocalCounselGate implements CounselGatePort {
  constructor(private readonly config: GrowthConfigService) {}

  async state(market: string): Promise<State> {
    const m = String(market ?? '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(m)) throw badRequest('INVALID_MARKET', 'market must be a two-letter code');
    let record: CounselSignoff;
    try { record = parseCounsel((await this.config.resolve(COUNSEL_KIND, { market: m })).payload); } catch { return this.unavailable(m); }
    const gates = [
      ...LOCAL_COLLECTION_MODES.map((k) => gateDecision(record, { kind: 'COLLECTION_MODE', key: k, market: m, real: true })),
      ...PAYOUT_ROUTES.map((k) => gateDecision(record, { kind: 'PAYOUT_ROUTE', key: k, market: m, real: true })),
    ].map((g) => ({ kind: g.kind, key: g.key, allowed: g.allowed, reason: g.reason as string, status: g.status as string }));
    return { market: m, counsel: { record: { status: record.status, reviewedOn: record.reviewedOn || '' } }, realBlocked: gates.filter((g) => !g.allowed).length, gates };
  }

  private unavailable(market: string): State {
    const gates = [
      ...LOCAL_COLLECTION_MODES.map((key) => ({ kind: 'COLLECTION_MODE', key })),
      ...PAYOUT_ROUTES.map((key) => ({ kind: 'PAYOUT_ROUTE', key })),
    ].map((g) => ({ ...g, allowed: false, reason: COUNSEL_STATE_UNAVAILABLE, status: COUNSEL_STATUS_UNAVAILABLE }));
    return { market, counsel: { record: { status: COUNSEL_STATUS_UNAVAILABLE, reviewedOn: '' } }, realBlocked: gates.length, gates };
  }
}
