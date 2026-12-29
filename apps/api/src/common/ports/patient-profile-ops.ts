import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { RequirementField } from '@kiorly/patient-identity';
import { ApiError } from '@kiorly/platform/common/errors';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PortClients, PortError } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * AH-C2 P12-11b-mp (Marketplace): the ONE client the Marketplace uses for the narrow `PatientProfile` read ops of backend-components 0.61.0 (P12-11b-bc, BC PR 210) on the
 * `patient-identity` port: `profileFacts` (N1), `surgicalIntakeMissing` (R28), `scanProfiles` (N6) and `contactChannelState` (N7). It is the sibling of `GuardianReads` and keeps its three rules:
 *  - a running Marketplace service has PortClients: every call goes through the `patient-identity` port (in process while `SEPARATION_PORT_PATIENT_IDENTITY_REMOTE` is OFF, signed HTTP when ON);
 *  - a process without ServicePortsModule (the plain AppModule in tests) uses the same SHARED owner code (`PatientService` methods), never a local `patientProfile` read;
 *  - fail closed: an unavailable owner (timeout, network, 5xx, circuit open, port not wired, malformed answer) is the typed 503 `OWNER_PORT_UNAVAILABLE`, never `exists: true`,
 *    never an empty page, never "nothing missing". A definitive owner refusal (4xx, for example `INVALID_INPUT`) keeps its status and code.
 * Nothing identifying crosses: booleans, `market`, `preferredLocale`, field names and opaque `sub` values. `createdAt` is NOT available (class F candidate): the sites that need it stay on their own read.
 */
export interface ProfileFacts { exists: boolean; live: boolean; hasPhone: boolean; hasEmail: boolean; market?: string; preferredLocale?: string }
/** The shared requirement names (`@kiorly/patient-identity`); the owner accepts only name, dob, sex and mobile and answers 400 INVALID_INPUT for any other. */
export type IntakeField = RequirementField;
export interface ScanProfilesPage { items: string[]; next: string | null }

/** N7 `contactChannelState` channels (the owner contract `CHANNELS`) and the owner's cap on one call (`CHANNEL_STATE_MAX`). */
export type ContactChannelName = 'WHATSAPP' | 'SMS' | 'EMAIL' | 'PUSH' | 'INAPP';
export interface ContactChannelState { hasAddress: boolean; suppressed: boolean }
export const CONTACT_CHANNELS: readonly ContactChannelName[] = ['WHATSAPP', 'SMS', 'EMAIL', 'PUSH', 'INAPP'];
export const CONTACT_CHANNELS_MAX = 8;

/** The typed 503 every converted site throws (and the fail-closed matrix pins) when the profile source cannot answer. */
export const profileUnavailable = (reason: string) => new ApiError(503, 'OWNER_PORT_UNAVAILABLE', 'The patient profile source did not answer; try again later', { port: 'patient-identity', reason });
/** The most subjects one `scanProfiles` page returns (the owner cap, `SCAN_PROFILES_MAX`); `reconcileBatch` pages of this size. */
export const SCAN_PROFILES_PAGE = 100;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const optText = (v: unknown): v is string | undefined => v === undefined || (typeof v === 'string' && v.length > 0);

const RETRYABLE_4XX = new Set([408, 425, 429]);
type Op = (input?: unknown) => Promise<unknown>;

@Injectable()
export class PatientProfileOps {
  private ports: PortClients | null | undefined;

  constructor(private readonly patients: PatientService, @Optional() private readonly ref?: ModuleRef) {}

  /** The port client when this process has one (Marketplace service); null in a process built from the plain AppModule. */
  private client(): { [op: string]: Op } | null {
    if (this.ports === undefined) {
      try { this.ports = this.ref?.get(PortClients, { strict: false }) ?? null; } catch { this.ports = null; }
    }
    return this.ports ? (this.ports.get('patient-identity') as unknown as { [op: string]: Op }) : null;
  }

  /**
   * Keep the owner's definitive 4xx refusal (a PortError or an owner ApiError below 500, except 408, 425 and 429, which are "try again" and read as unavailable).
   * EVERYTHING else is the typed 503: a port failure, a 5xx, a database error in the in-process owner code, a missing PortClients (TypeError). Never a generic 500, never a default.
   */
  private async answered<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      const status = e instanceof PortError ? e.status : e instanceof ApiError ? e.getStatus() : undefined;
      if (status !== undefined && status >= 400 && status < 500 && !RETRYABLE_4XX.has(status)) {
        throw new ApiError(status, (e as { code?: string }).code ?? 'REFUSED', (e as Error).message || 'Profile read refused');
      }
      throw profileUnavailable(e instanceof PortError ? e.code : 'OWNER_ERROR');
    }
  }

  /** N1 `profileFacts`: one answer per subject. An unknown or blank subject is `exists: false` (the owner's rule). A malformed answer is the typed 503, never a default. */
  async profileFacts(sub: string): Promise<ProfileFacts> {
    const c = this.client();
    const raw = (await this.answered(async () => (c ? c.profileFacts({ sub }) : this.patients.profileFacts({ sub })))) as Partial<ProfileFacts> | null;
    if (!raw || !isBool(raw.exists) || !isBool(raw.live) || !isBool(raw.hasPhone) || !isBool(raw.hasEmail) || !optText(raw.market) || !optText(raw.preferredLocale)) throw profileUnavailable('BAD_RESPONSE');
    return { exists: raw.exists, live: raw.exists && raw.live, hasPhone: raw.hasPhone, hasEmail: raw.hasEmail, ...(raw.market ? { market: raw.market } : {}), ...(raw.preferredLocale ? { preferredLocale: raw.preferredLocale } : {}) };
  }

  /** R28 `surgicalIntakeMissing`: the required fields still missing, computed on the owner with the shared `hasField`. `required` is the caller's resolved list (it keeps reading its own env). */
  async surgicalIntakeMissing(sub: string, required: readonly IntakeField[]): Promise<IntakeField[]> {
    const c = this.client();
    const input = { sub, required: [...required] };
    const raw = (await this.answered(async () => (c ? c.surgicalIntakeMissing(input) : this.patients.surgicalIntakeMissing(input)))) as { missing?: unknown } | null;
    const m = raw?.missing;
    // Every returned name must be one the caller asked for: a substituted or invented name is a bad answer, never "nothing missing".
    if (!Array.isArray(m) || m.some((f) => typeof f !== 'string' || !(required as readonly string[]).includes(f))) throw profileUnavailable('BAD_RESPONSE');
    return m as IntakeField[];
  }

  /** N6 `scanProfiles` (list mode): live subjects ordered by `sub` ascending after the cursor, at most `limit` (1 to 100). `next` is the last `sub` ONLY when the page is full (today's R18 rule). */
  async scanLiveSubs(afterSub: string | null, limit: number): Promise<ScanProfilesPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > SCAN_PROFILES_PAGE) throw new ApiError(400, 'INVALID_INPUT', `limit must be an integer from 1 to ${SCAN_PROFILES_PAGE}`);
    const c = this.client();
    const input = { mode: 'list', liveOnly: true, limit, ...(afterSub ? { afterSub } : {}) };
    const raw = (await this.answered(async () => (c ? c.scanProfiles(input) : this.patients.scanProfiles(input)))) as { items?: unknown; next?: unknown } | null;
    const items = raw?.items;
    if (!Array.isArray(items) || items.length > limit || items.some((r) => !r || typeof (r as { sub?: unknown }).sub !== 'string')) throw profileUnavailable('BAD_RESPONSE');
    const subs = (items as Array<{ sub: string }>).map((r) => r.sub);
    // The page rule is decided HERE from what was returned (full page = a next cursor), so a lying `next` cannot end the sweep early or loop it.
    return { items: subs, next: subs.length === limit ? subs[subs.length - 1]! : null };
  }

  /**
   * N7 `contactChannelState`: per requested channel `{ hasAddress, suppressed }` with the address hashed ON THE OWNER (no phone or
   * email value crosses). `market` is the caller's own value when passed (the gate's `marketArg ?? profile.market`), otherwise the
   * owner falls back to the profile market / `EG` exactly as before. Fail closed: an owner that refuses, times out, throws or
   * answers a malformed/partial/unrequested-channel answer is the typed 503, never "not suppressed". Input validation (1-8
   * unique supported channels) refuses with 400 BEFORE any owner call.
   */
  async contactChannels(sub: string, channels: readonly ContactChannelName[], market?: string): Promise<Map<string, ContactChannelState>> {
    if (!Array.isArray(channels) || channels.length === 0 || channels.length > CONTACT_CHANNELS_MAX || new Set(channels).size !== channels.length || channels.some((c) => !CONTACT_CHANNELS.includes(c))) {
      throw new ApiError(400, 'INVALID_INPUT', `channels must hold 1 to ${CONTACT_CHANNELS_MAX} distinct supported channels`);
    }
    const input = { sub, channels: [...channels], ...(market !== undefined ? { market } : {}) };
    const c = this.client();
    const raw = (await this.answered(async () => (c ? c.contactChannelState(input) : this.patients.contactChannelState(input)))) as { items?: unknown } | null;
    const items = raw?.items;
    if (!Array.isArray(items) || items.length !== channels.length) throw profileUnavailable('BAD_RESPONSE');
    const out = new Map<string, ContactChannelState>();
    for (const item of items) {
      const r = item as { channel?: unknown; hasAddress?: unknown; suppressed?: unknown } | null;
      if (!r || typeof r.channel !== 'string' || !channels.includes(r.channel as ContactChannelName) || typeof r.hasAddress !== 'boolean' || typeof r.suppressed !== 'boolean' || out.has(r.channel)) {
        throw profileUnavailable('BAD_RESPONSE');
      }
      out.set(r.channel, { hasAddress: r.hasAddress, suppressed: r.suppressed });
    }
    if (out.size !== channels.length) throw profileUnavailable('BAD_RESPONSE');
    return out;
  }
}
