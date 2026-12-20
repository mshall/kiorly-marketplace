/**
 * Legacy wire / stored enum names that Kiorly retired (founder rule: one brand). The bridge is ADDITIVE: new values are written, the old ones are still ACCEPTED on read
 * (values already stored in rows, or sent by N-1 clients and partners). It is the only place, besides the alias maps it names, where the old spellings are allowed to live.
 * TODO-REMOVE 2027-03-31: delete the pairs (and the callers' `enumAliases` reads) once the stored rows are backfilled and no N-1 consumer remains.
 */
const LEGACY_BY_KIORLY: Readonly<Record<string, string>> = Object.freeze({
  KIORLY: 'KIOREX',
  KIORLY_APP: 'KIOREX_APP',
  KIORLY_BOOKING: 'KIOREX_BOOKING',
  KIORLY_ORDER: 'KIOREX_ORDER',
  KIORLY_OPS: 'KIOREX_OPS',
  KIORLY_PROVIDER: 'KIOREX_PROVIDER',
  KIORLY_TELEMEDICINE: 'KIOREX_TELEMEDICINE',
  KIORLY_VAULT: 'KIOREX_VAULT',
  KIORLY_WHATSAPP: 'KIOREX_WHATSAPP',
  KIORLY_MARKETPLACE: 'KIOREX_MARKETPLACE',
  kiorly: 'kiorex',
  kiorly_whatsapp: 'kiorex_whatsapp',
});
const KIORLY_BY_LEGACY: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(Object.entries(LEGACY_BY_KIORLY).map(([k, l]) => [l, k])));

/** The Kiorly spelling of a value (a legacy spelling is mapped, anything else is returned unchanged). */
export const kiorlyEnum = (v: string): string => KIORLY_BY_LEGACY[v] ?? v;
/** The legacy spelling of a Kiorly value, or the value itself when it never had one. For sending to a consumer that has not adopted the Kiorly name. */
export const legacyEnum = (v: string): string => LEGACY_BY_KIORLY[v] ?? v;
/** Both spellings, Kiorly first: use in `where: { col: { in: enumAliases(v) } }` and in `includes` checks so stored legacy rows are still found. */
export const enumAliases = (v: string): string[] => {
  const k = kiorlyEnum(v);
  const l = LEGACY_BY_KIORLY[k];
  return l ? [k, l] : [k];
};
export const isEnum = (actual: string | null | undefined, expected: string): boolean => !!actual && enumAliases(expected).includes(actual);

/**
 * Outbound spelling for partner products that have not adopted the Kiorly names yet (Clinic, Pharmacy, Lab, Radiology, Dental ship their own contracts catalogue).
 * Default `legacy` (what N-1 partners understand); set PARTNER_WIRE_NAMES=kiorly once every partner accepts the new values (same switch pattern as FLAG_WIRE_KEY_NAMES).
 */
export const partnerWireMode = (env: string | undefined = process.env.PARTNER_WIRE_NAMES): 'kiorly' | 'legacy' => (env === 'kiorly' ? 'kiorly' : 'legacy');
export const wireEnum = (v: string, mode: 'kiorly' | 'legacy' = partnerWireMode()): string => (mode === 'kiorly' ? kiorlyEnum(v) : legacyEnum(v));
/** Reference fields exchanged with partners: BOTH names are sent (an extra field is ignored by a receiver that only knows one); receivers read the Kiorly one first. */
export const dualRef = (name: 'PatientRef' | 'UserRef' | 'Ref', value: string): Record<string, string> => ({ [`kiorly${name}`]: value, [`kiorex${name}`]: value });
/** Reads a reference field sent under either name (Kiorly first). */
export const readRef = (body: Record<string, unknown> | null | undefined, name: 'PatientRef' | 'UserRef' | 'Ref'): unknown => body?.[`kiorly${name}`] ?? body?.[`kiorex${name}`];

/**
 * Environment variables renamed to the Kiorly spelling: the Kiorly name is read first, the legacy name is still read when only it is set (task definitions are re-pointed by the
 * infra owner, see Docs/recovery/PROVIDER_RENAME_PLAN.md). TODO-REMOVE 2027-03-31.
 */
export const LEGACY_ENV_NAMES: Readonly<Record<string, string>> = Object.freeze({
  KX_SECRET_PASSPORT_KIORLY_PLATFORM_SERVICE: 'KX_SECRET_PASSPORT_KIOREX_PLATFORM_SERVICE',
});
export const readEnvWithLegacy = (env: NodeJS.ProcessEnv, name: string): string | undefined => env[name] || (LEGACY_ENV_NAMES[name] ? env[LEGACY_ENV_NAMES[name]!] : undefined) || undefined;
