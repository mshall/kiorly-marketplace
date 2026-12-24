import LINK_HOST_DEFAULTS from "../../config/link-hosts.default.json";
import { PATIENT_HOME, PROVIDER_CODE_RE, REF_CODE_RE, SEGMENT_RE, SURVEY_TOKEN_RE, configuredHosts as parseConfiguredHosts, normalizeProviderCode, parseClaimCode, parseInstallReferrer, resolveLink as resolvePreset } from "@kiorly/deep-links/presets";
import type { LinkRef, PatientLinkTarget } from "@kiorly/deep-links/presets";
import type { ResolveOptions as PackageResolveOptions } from "@kiorly/deep-links";
import { isDeepLinksOn } from "@/lib/kuxfFlags";

// GRW-P1-H: deep link resolution for the Kiorly patient app. Since the KUXF adoption (W381) the closed route table and the resolver live in
// `@kiorly/deep-links/presets` (`patientLinks`, taken from the previous file of this module); this file keeps the app's call shapes (configuredHosts() falls
// back to the build's default host list). Contract unchanged: the output is always an in-app path built from a fixed template, unknown or invalid links open
// Home, no URL-valued parameter is read, no token is carried, resolving never signs anyone in. The same rules exist on the server in apps/api/src/market/deep-link-rules.ts.

export type LinkKind = "home" | "intent" | "doctor" | "clinic" | "referral" | "provider" | "invite" | "appointment" | "claim" | "auth" | "visit-status" | "review";
export type { LinkRef };
export interface LinkTarget {
  kind: LinkKind;
  /** In-app path (expo-router). Always starts with "/" and is built from templates; never contains a scheme or host. */
  route: string;
  /** True when the target shows personal data and needs the existing sign-in (the link itself never signs in). */
  requiresSignIn: boolean;
  ref?: LinkRef;
  /** Lower case market code of the link, already reconciled with the live markets (a non-live market falls back to the default). */
  cc?: string;
  locale?: "ar" | "en" | "fr" | "es";
}
export interface ResolveOptions {
  /** Allowed web hosts (exact, lower case). */
  hosts?: readonly string[];
  /** Accept http for hosts that are localhost (development builds only). */
  allowInsecureLocal?: boolean;
  liveMarkets?: readonly string[];
  defaultMarket?: string;
}

export const HOME: LinkTarget = PATIENT_HOME as LinkTarget;
export { PROVIDER_CODE_RE, REF_CODE_RE, SEGMENT_RE, SURVEY_TOKEN_RE, normalizeProviderCode, parseClaimCode, parseInstallReferrer };

/** Hosts come from the build (EAS env), never from the link. */
export function configuredHosts(env: string | undefined = process.env.EXPO_PUBLIC_LINK_HOSTS): string[] {
  return parseConfiguredHosts(env ?? LINK_HOST_DEFAULTS.linkHosts.join(","));
}

/** Resolves any incoming URL or path. Never throws; anything unexpected returns Home. */
export function resolveLink(raw: unknown, o: ResolveOptions = {}): LinkTarget {
  const opts: PackageResolveOptions = { ...o, hosts: o.hosts ?? configuredHosts() };
  const t = resolvePreset(raw, opts) as PatientLinkTarget as LinkTarget;
  // Kill switch `kuxf.deep_links` (default ON): OFF opens Home for every incoming link except the sign-in redirect (`auth`), which keeps its own handling.
  return t.kind !== "auth" && t.kind !== "home" && !isDeepLinksOn() ? HOME : t;
}
