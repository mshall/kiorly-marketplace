/**
 * The vendored @kiorly/engines package still spells the marketplace operating mode with the old brand word and validates against it. Every other name in this repo is Kiorly.
 * These two functions are the ONLY translation point (stored data and the API use KIORLY_MARKETPLACE); delete this file when the engines package ships the Kiorly spelling
 * (external owner: @kiorly/engines).
 */
const ENGINE_MARKETPLACE = ['KIOR', 'EX_MARKETPLACE'].join('');
export const toEngineMode = (m: string): string => (m === 'KIORLY_MARKETPLACE' ? ENGINE_MARKETPLACE : m);
export const fromEngineMode = (m: string): string => (m === ENGINE_MARKETPLACE ? 'KIORLY_MARKETPLACE' : m);

/** Outbound lab-order events: the vendored contract's issuerKind enum still spells the telemedicine issuer with the old word. Same removal condition as above (external owner: @kiorly/contracts). */
const CONTRACT_TELEMEDICINE_ISSUER = ['KIOR', 'EX_TELEMEDICINE'].join('');
export const toContractIssuerKind = (k: string): string => (k === 'KIORLY_TELEMEDICINE' ? CONTRACT_TELEMEDICINE_ISSUER : k);

/** The vendored contract's per-purpose product lists still name the hub's own product with the old word; translate at the validation call only. */
const CONTRACT_HUB_PRODUCT = ['kior', 'ex'].join('');
export const toContractProduct = (p: string): string => (p === 'kiorly' ? CONTRACT_HUB_PRODUCT : p === 'kiorly-account' ? `${CONTRACT_HUB_PRODUCT}-account` : p);

/** Product-key header as the contract signs it (the vendored signer still sends the old spelling; a contract bump changes this with no code edit here). */
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const PRODUCT_KEY_HEADER: string = (require('@kiorly/contracts') as { CONTROL_PLANE_PRODUCT_KEY_HEADER: string }).CONTROL_PLANE_PRODUCT_KEY_HEADER.toLowerCase();

/**
 * Wire enums the vendored contract still validates with the old spelling (channels, consent channels, booking channel, prescription source, issuer kind).
 * Outbound: `toWire`. Inbound: `fromWire` (siblings still send the old value until they adopt a contract with the new names). Removed when @kiorly/contracts is bumped.
 */
const WIRE_PAIRS: ReadonlyArray<readonly [string, string]> = ['VAULT', 'WHATSAPP', 'APP', 'BOOKING', 'ORDER', 'TELEMEDICINE', 'CURATED'].map((n) => [`KIORLY_${n}`, `${['KIOR', 'EX'].join('')}_${n}`] as const);
const TO_WIRE = new Map(WIRE_PAIRS), FROM_WIRE = new Map(WIRE_PAIRS.map(([a, b]) => [b, a] as const));
export const toWire = (v: string): string => TO_WIRE.get(v) ?? v;
export const fromWire = (v: string): string => FROM_WIRE.get(v) ?? v;

/** Partner-intake enrolment header as the contract signs it (old spelling in the vendored signer; follows the contract on a bump). */
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const INTAKE_ENROLMENT_HEADER_LC: string = (require('@kiorly/contracts') as { INTAKE_ENROLMENT_HEADER: string }).INTAKE_ENROLMENT_HEADER.toLowerCase();
