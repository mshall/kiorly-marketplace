import { normalizeDistrict } from '@kiorly/platform/common/district';
import { INTEREST_SERVICES, InterestError, normalizeContact } from './launch-interest';

/**
 * The optional second step after a launch sign-up (Depth Master 03.3): region, district, broad service, preferred channel.
 * Closed vocabularies only. No clinical history, no free text. Nothing here is marketing consent: the one-time launch consent is never reused.
 */
export const REGIONS = ['cairo', 'giza', 'alexandria', 'qalyubia', 'sharqia', 'dakahlia', 'beheira', 'gharbia', 'monufia', 'kafr-el-sheikh', 'damietta', 'port-said', 'ismailia', 'suez', 'north-sinai', 'south-sinai', 'fayoum', 'beni-suef', 'minya', 'assiut', 'sohag', 'qena', 'luxor', 'aswan', 'red-sea', 'new-valley', 'matrouh'] as const;
export type Region = (typeof REGIONS)[number];
export const CHANNELS = ['SMS', 'EMAIL'] as const;

export interface PrefsInput { token?: unknown; region?: unknown; district?: unknown; service?: unknown; channel?: unknown; altContact?: unknown }
export interface PrefsClean { token: string; region: Region | null; district: string | null; service: string | null; channel: 'SMS' | 'EMAIL' | null; alt: { kind: 'PHONE' | 'EMAIL'; value: string } | null }

export function cleanPreferences(i: PrefsInput, primary: 'PHONE' | 'EMAIL'): PrefsClean {
  if (typeof i.token !== 'string' || i.token.length < 16) throw new InterestError('INVALID_TOKEN', 'Invalid token');
  const region = i.region === undefined || i.region === null || i.region === '' ? null : String(i.region).trim().toLowerCase();
  if (region !== null && !(REGIONS as readonly string[]).includes(region)) throw new InterestError('INVALID_REGION', `region must be one of the governorate codes`);
  const district = i.district === undefined || i.district === null || i.district === '' ? null : normalizeDistrict(i.district);
  if (i.district && !district) throw new InterestError('INVALID_DISTRICT', 'district must be a district code, never an address');
  const service = i.service === undefined || i.service === null || i.service === '' ? null : String(i.service);
  if (service !== null && !(INTEREST_SERVICES as readonly string[]).includes(service)) throw new InterestError('INVALID_SERVICE', 'service must be one of the broad service codes');
  const channel = i.channel === undefined || i.channel === null || i.channel === '' ? null : String(i.channel).toUpperCase();
  if (channel !== null && !(CHANNELS as readonly string[]).includes(channel)) throw new InterestError('INVALID_CHANNEL', 'channel must be SMS or EMAIL');
  let alt: PrefsClean['alt'] = null;
  if (i.altContact !== undefined && i.altContact !== null && i.altContact !== '') {
    const c = typeof i.altContact === 'string' ? normalizeContact(i.altContact) : null;
    if (!c) throw new InterestError('INVALID_CONTACT', 'A valid Egyptian mobile number or e-mail address is required');
    alt = c;
  }
  const primaryChannel = primary === 'EMAIL' ? 'EMAIL' : 'SMS';
  if (channel && channel !== primaryChannel) {
    if (!alt || (alt.kind === 'EMAIL' ? 'EMAIL' : 'SMS') !== channel) throw new InterestError('CHANNEL_NEEDS_CONTACT', 'A different channel needs a contact for that channel');
  }
  if (alt && (alt.kind === primary)) alt = null; // same kind as the one already held: nothing to add
  return { token: i.token, region: region as Region | null, district, service, channel: channel as PrefsClean['channel'], alt };
}

export const MIN_GROUP = 5;
export interface DemandRow { region: string | null; district: string | null; service: string; waiting: number }
export interface DemandCell { region: string | null; district: string | null; service: string; waiting: number | null; suppressed: boolean; verifiedSupply: number | null }

/**
 * Aggregated demand per region and service against verified supply. Any group smaller than MIN_GROUP is not shown: it is folded into one "other"
 * cell, and if that cell is also below MIN_GROUP its count is withheld too. Districts are shown only when their own group clears the threshold.
 */
export function aggregateDemand(rows: DemandRow[], supplyByRegion: Record<string, number>, k = MIN_GROUP): { cells: DemandCell[]; other: { waiting: number | null; suppressed: boolean }; minGroup: number } {
  const key = (r: DemandRow, withDistrict: boolean) => `${r.region ?? '-'}|${withDistrict ? r.district ?? '-' : ''}|${r.service}`;
  const sum = (withDistrict: boolean) => {
    const m = new Map<string, DemandRow>();
    for (const r of rows) { const kk = key(r, withDistrict); const cur = m.get(kk); if (cur) cur.waiting += r.waiting; else m.set(kk, { region: r.region, district: withDistrict ? r.district : null, service: r.service, waiting: r.waiting }); }
    return [...m.values()];
  };
  const out: DemandCell[] = [];
  let folded = 0;
  // a district cell only when it clears k; its people otherwise stay in their region cell
  const regionTotal = new Map(sum(false).map((c) => [`${c.region ?? '-'}|${c.service}`, c.waiting]));
  const shown = sum(true).filter((c) => c.district !== null && c.waiting >= k);
  const shownBy = new Map<string, number>();
  for (const c of shown) shownBy.set(`${c.region ?? '-'}|${c.service}`, (shownBy.get(`${c.region ?? '-'}|${c.service}`) ?? 0) + c.waiting);
  // no differencing: a district cell appears only if what is left of its region is nothing or itself clears k
  const safe = (c: DemandRow) => { const g = `${c.region ?? '-'}|${c.service}`; const rest = (regionTotal.get(g) ?? 0) - (shownBy.get(g) ?? 0); return rest === 0 || rest >= k; };
  for (const c of shown.filter(safe)) out.push({ ...c, waiting: c.waiting, suppressed: false, verifiedSupply: c.region ? supplyByRegion[c.region] ?? 0 : null });
  for (const c of sum(false)) {
    if (c.waiting >= k) out.push({ ...c, suppressed: false, verifiedSupply: c.region ? supplyByRegion[c.region] ?? 0 : null });
    else folded += c.waiting;
  }
  out.sort((a, b) => (b.waiting ?? 0) - (a.waiting ?? 0));
  return { cells: out, other: folded >= k ? { waiting: folded, suppressed: false } : { waiting: null, suppressed: folded > 0 }, minGroup: k };
}
