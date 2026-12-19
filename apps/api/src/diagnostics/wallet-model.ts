import { toCanonical, unitInfo, type UnitFamily } from './ucum';

/**
 * Diagnostic Wallet data model (ADR-076). One WalletResult per analyte per report version, built from the contract event
 * LabStructuredResultsShared (or from a patient upload, which carries no structured values at all). Originals are kept verbatim.
 */
export type VerifyStatus = 'VERIFIED' | 'UNVERIFIED' | 'WITHDRAWN';
export interface PerformingLab { labId: string; name: string; branch?: string }
export interface WalletResult {
  recordId: string; reportId: string; reportVersion: number; verifyStatus: VerifyStatus; verifyRef?: string | null;
  analyteKey: string; analyteName: string; testCode?: string; loincNum?: string;
  valueType: 'NUMERIC' | 'TEXT' | 'QUALITATIVE';
  /** Original value exactly as the lab released it. */
  value: number | string; unit?: string; ucumUnit?: string;
  refLow?: number | null; refHigh?: number | null; refText?: string; flag?: string; method?: string;
  performingLab: PerformingLab;
  collectedAt?: string; releasedAt?: string;
  /** Derived, never replaces the original: present only when the unit is recognised. */
  normalised?: { value: number; unit: string; family: UnitFamily };
}

const clean = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const cap = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined);
/**
 * D-69 minimum necessary data collection: lab provenance is an allow-list projection of the event's
 * performingLab object. Any other field a sender attaches (contact details, addresses, extra ids, free text)
 * is never stored, encrypted or shared.
 */
export function performingLabOf(raw: unknown): PerformingLab {
  const x = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const branch = cap(x.branch, 200);
  return { labId: cap(x.labId, 100) ?? '', name: cap(x.name, 200) ?? '', ...(branch !== undefined ? { branch } : {}) };
}
export function analyteKeyOf(i: { loincNum?: string; testCode?: string; analyteName: string }): string {
  return i.loincNum ? `loinc:${i.loincNum.trim()}` : `name:${clean(i.testCode ? `${i.testCode}|${i.analyteName}` : i.analyteName)}`;
}
export function methodKey(m?: string | null): string | null { const k = m ? clean(m) : ''; return k || null; }

/** Event items -> wallet results. Items that do not carry the required fields are dropped, never repaired. */
export function resultsFromEvent(e: { reportId: string; reportVersion: number; verifyRef?: string; performingLab: PerformingLab; collectedAt?: string; releasedAt?: string; items: any[] }, recordId: string): WalletResult[] {
  const out: WalletResult[] = [];
  const lab = performingLabOf(e.performingLab);
  for (const it of Array.isArray(e.items) ? e.items : []) {
    if (!it || typeof it.analyteName !== 'string' || !it.analyteName.trim() || !['NUMERIC', 'TEXT', 'QUALITATIVE'].includes(it.valueType)) continue;
    const numeric = it.valueType === 'NUMERIC';
    if (numeric ? typeof it.value !== 'number' || !Number.isFinite(it.value) : typeof it.value !== 'string') continue;
    const r: WalletResult = {
      recordId, reportId: e.reportId, reportVersion: e.reportVersion, verifyStatus: 'VERIFIED', verifyRef: e.verifyRef ?? null,
      analyteKey: analyteKeyOf(it), analyteName: it.analyteName.slice(0, 200), testCode: it.testCode, loincNum: it.loincNum, valueType: it.valueType, value: it.value, unit: it.unit, ucumUnit: it.ucumUnit,
      refLow: it.refLow ?? null, refHigh: it.refHigh ?? null, refText: it.refText, flag: it.flag, method: it.method, performingLab: lab, collectedAt: e.collectedAt, releasedAt: e.releasedAt,
    };
    if (numeric) { const n = toCanonical(it.value, it.unit, it.ucumUnit); if (n) r.normalised = n; }
    out.push(r);
  }
  return out;
}

export type NotComparableReason = 'METHOD_UNKNOWN' | 'METHOD_DIFFERS' | 'UNIT_UNKNOWN' | 'UNIT_FAMILY_DIFFERS' | 'NOT_NUMERIC' | 'WITHDRAWN';
export interface TrendPoint { recordId: string; reportVersion: number; at: string | null; value: number; unit: string; originalValue: number; originalUnit?: string; performingLab: string; flag?: string }
export interface TrendSeries { analyteKey: string; analyteName: string; method: string | null; unitFamily: UnitFamily; unit: string; points: TrendPoint[] }
export interface SeparateEntry { recordId: string; reportVersion: number; at: string | null; originalValue: number | string; originalUnit?: string; method?: string; performingLab: string; reason: NotComparableReason }
export interface AnalyteTrend { analyteKey: string; analyteName: string; series: TrendSeries[]; separate: SeparateEntry[] }

/**
 * Trends only when METHOD and UNIT FAMILY match. Per analyte: results are grouped by (method, unit family). A group with 2+ points is a trend
 * series on the family's canonical unit. Everything else (unknown method, unknown unit, different family, non numeric, withdrawn) is listed under
 * `separate` with a closed reason code and is never drawn on a line with the others. Only the newest version of a report counts.
 */
export function buildTrends(results: WalletResult[]): AnalyteTrend[] {
  const latest = new Map<string, WalletResult>();
  for (const r of results) { const k = `${r.reportId}|${r.analyteKey}`; const c = latest.get(k); if (!c || r.reportVersion > c.reportVersion) latest.set(k, r); }
  const by = new Map<string, WalletResult[]>();
  for (const r of latest.values()) by.set(r.analyteKey, [...(by.get(r.analyteKey) ?? []), r]);
  const out: AnalyteTrend[] = [];
  for (const [analyteKey, rs] of by) {
    const separate: SeparateEntry[] = []; const groups = new Map<string, TrendPoint[]>(); const meta = new Map<string, { method: string | null; family: UnitFamily; unit: string }>();
    const at = (r: WalletResult) => r.collectedAt ?? r.releasedAt ?? null;
    const sep = (r: WalletResult, reason: NotComparableReason) => separate.push({ recordId: r.recordId, reportVersion: r.reportVersion, at: at(r), originalValue: r.value, originalUnit: r.unit, method: r.method, performingLab: r.performingLab.name, reason });
    for (const r of rs) {
      if (r.verifyStatus === 'WITHDRAWN') { sep(r, 'WITHDRAWN'); continue; }
      if (r.valueType !== 'NUMERIC' || typeof r.value !== 'number') { sep(r, 'NOT_NUMERIC'); continue; }
      const mk = methodKey(r.method);
      const u = r.normalised ?? (unitInfo(r.unit, r.ucumUnit).recognised ? toCanonical(r.value, r.unit, r.ucumUnit) : null);
      if (!u) { sep(r, 'UNIT_UNKNOWN'); continue; }
      if (!mk) { sep(r, 'METHOD_UNKNOWN'); continue; }
      const g = `${mk}|${u.family}`;
      groups.set(g, [...(groups.get(g) ?? []), { recordId: r.recordId, reportVersion: r.reportVersion, at: at(r), value: u.value, unit: u.unit, originalValue: r.value, originalUnit: r.unit, performingLab: r.performingLab.name, flag: r.flag }]);
      meta.set(g, { method: r.method ?? null, family: u.family, unit: u.unit });
    }
    const series: TrendSeries[] = [];
    const multi = groups.size > 1;
    for (const [g, pts] of groups) {
      const m = meta.get(g)!;
      if (pts.length >= 2 || !multi) { series.push({ analyteKey, analyteName: rs[0].analyteName, method: m.method, unitFamily: m.family, unit: m.unit, points: [...pts].sort((x, y) => String(x.at).localeCompare(String(y.at))) }); continue; }
      // a lone point next to another group: it is NOT joined to it. Say why: same method but another unit family, or another method.
      const mk = g.split('|')[0];
      const sameMethodOtherFamily = [...groups.keys()].some((k) => k !== g && k.split('|')[0] === mk);
      const p = pts[0];
      separate.push({ recordId: p.recordId, reportVersion: p.reportVersion, at: p.at, originalValue: p.originalValue, originalUnit: p.originalUnit, method: m.method ?? undefined, performingLab: p.performingLab, reason: sameMethodOtherFamily ? 'UNIT_FAMILY_DIFFERS' : 'METHOD_DIFFERS' });
    }
    out.push({ analyteKey, analyteName: rs[0].analyteName, series, separate });
  }
  return out.sort((a, b) => a.analyteName.localeCompare(b.analyteName));
}
