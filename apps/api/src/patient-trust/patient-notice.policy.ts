import { PURPOSE_DEFAULT_ON, PURPOSE_LOCKED_ON, type NoticePurpose } from './patient-notice.catalogue';

/** Fatigue limits for the OUTER channels (push, SMS, WhatsApp, e-mail). The in-app inbox item is never dropped by a cap: the notice is always findable in the app. */
export const NOTICE_LIMITS = { perDay: 4, perWeek: 10, burstPer10Min: 3 } as const;

export interface NoticeCounts { day: number; week: number; burst: number }
export type CapDecision = 'OK' | 'RATE_LIMIT' | 'CAP_DAY' | 'CAP_WEEK';

/** Pure: which limit (if any) stops an OUTER-channel send. ACCOUNT notices (activation) skip the day and week caps but never the burst limit. */
export function capDecision(c: NoticeCounts, purpose: NoticePurpose, limits = NOTICE_LIMITS): CapDecision {
  if (c.burst >= limits.burstPer10Min) return 'RATE_LIMIT';
  if (PURPOSE_LOCKED_ON.has(purpose)) return 'OK';
  if (c.day >= limits.perDay) return 'CAP_DAY';
  if (c.week >= limits.perWeek) return 'CAP_WEEK';
  return 'OK';
}

/** Pure: the effective choice for a purpose (stored row, else the default). A locked purpose is always on. */
export const purposeEnabled = (purpose: NoticePurpose, stored: boolean | undefined): boolean => PURPOSE_LOCKED_ON.has(purpose) ? true : (stored ?? PURPOSE_DEFAULT_ON[purpose]);

/** Pure: the outer channels for one send. Push when the person has a device, else e-mail when there is an address; none = the in-app inbox only. No channel is invented. */
export function outerChannels(a: { hasPushDevice: boolean; hasEmail: boolean }): string[] {
  if (a.hasPushDevice) return ['PUSH'];
  if (a.hasEmail) return ['EMAIL'];
  return [];
}
