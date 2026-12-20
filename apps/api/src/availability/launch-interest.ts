import { normalizeDistrict } from '@kiorly/platform/common/district';
import { legacyLocale } from '@kiorly/platform/common/locales';

/** Closed vocabulary: no free text is ever stored from this form. */
export const INTEREST_SERVICES = ['any', 'doctors', 'physiotherapy', 'home_nursing', 'dental', 'lab', 'imaging', 'pharmacy'] as const;
export type InterestService = (typeof INTEREST_SERVICES)[number];
/** The version key of the consent wording the patient saw (web keys sr.prelaunch.consent). A wording change bumps it. */
export const CONSENT_TEXT_VERSION = 'launch-interest-v1';
/** Version key of the separate, optional marketing wording. PROPOSED: not approved legal text. */
export const MARKETING_TEXT_VERSION = 'launch-marketing-v1';

/** PROPOSED wording of the one-off launch notice (transactional: it is the thing the person asked for). Needs founder and counsel approval before the first real send. */
export const LAUNCH_NOTICE_PROPOSED = {
  ar: 'كيورلي أصبحت متاحة الآن في منطقتك. يمكنك البحث والحجز من kiorly.com. للإيقاف أرسل STOP.',
  en: 'Kiorly is now available in your area. Search and book at kiorly.com. Reply STOP to stop.',
} as const;

export interface InterestInput { market?: unknown; service?: unknown; district?: unknown; kind?: unknown; contact?: unknown; consent?: unknown; marketingConsent?: unknown; locale?: unknown }
export interface InterestClean { market: string; service: InterestService; district: string | null; kind: 'LAUNCH' | 'COVERAGE'; contactKind: 'PHONE' | 'EMAIL'; contact: string; locale: 'ar' | 'en'; marketing: boolean }
export class InterestError extends Error { constructor(public readonly code: string, message: string) { super(message); } }

import { normalizeContact } from '@kiorly/platform/common/contact-normalize';
export { normalizeContact };

export function cleanInterest(i: InterestInput): InterestClean {
  if (i.consent !== true) throw new InterestError('CONSENT_REQUIRED', 'Consent to be contacted is required');
  const market = typeof i.market === 'string' ? i.market.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(market)) throw new InterestError('INVALID_MARKET', 'market must be a two-letter country code');
  const service = (i.service ?? 'any') as string;
  if (!(INTEREST_SERVICES as readonly string[]).includes(service)) throw new InterestError('INVALID_SERVICE', `service must be one of ${INTEREST_SERVICES.join(', ')}`);
  const kind = i.kind === 'COVERAGE' ? 'COVERAGE' : 'LAUNCH';
  const district = i.district === undefined || i.district === null || i.district === '' ? null : normalizeDistrict(i.district);
  if (i.district && !district) throw new InterestError('INVALID_DISTRICT', 'district must be a district code, never an address');
  const c = typeof i.contact === 'string' ? normalizeContact(i.contact) : null;
  if (!c) throw new InterestError('INVALID_CONTACT', 'A valid Egyptian mobile number or e-mail address is required');
  return { market, service: service as InterestService, district, kind, contactKind: c.kind, contact: c.value, locale: legacyLocale(i.locale), marketing: i.marketingConsent === true };
}
