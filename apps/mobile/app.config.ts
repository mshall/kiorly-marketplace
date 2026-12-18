import fs from "node:fs";
import type { ConfigContext, ExpoConfig } from "expo/config";
import { applicationId, assertEnvironmentIsolation, displayName, variantFor } from "@kiorly/mobile-foundation";

/**
 * Dynamic layer over app.json (which stays the single source for name, ids, icons and plugins). Everything that differs per environment or
 * carries credentials comes from ENV / EAS file secrets, never from the repo:
 *
 *   GOOGLE_SERVICES_JSON          path to the Firebase Android config (EAS "file" env var; locally ./config/firebase/google-services.json)
 *   GOOGLE_SERVICE_INFO_PLIST     path to the Firebase iOS config    (EAS "file" env var; locally ./config/firebase/GoogleService-Info.plist)
 *   EAS_PROJECT_ID                EAS project id (push tokens + OTA updates)
 *   EAS_UPDATES_URL               optional, https://u.expo.dev/<project id>
 *   APP_LINK_HOST                 universal/app link host (compile time), per environment profile in config/env/<profile>.env (generated from the URL registry); the checked-in default is production
 *   APP_ENV                       picks the build variant (dev, test, pilot, prod): application id, name and icon ribbon come from @kiorly/mobile-foundation
 *   EAS_BUILD_PROFILE             set by EAS: development | preview | production
 *
 * A production build without the Firebase files fails HERE with a clear message instead of shipping an app that can never register for push.
 * Placeholders are documented in config/firebase/README.md; the real files are git-ignored.
 */
// ---- GRW-P1-H: Universal Links / App Links (kept in this file: Expo's config loader cannot resolve sibling TS modules) ----
/**
 * Universal Links (iOS associated domains) and Android App Links (verified intent filters) for the patient app (GRW-P1-H).
 * The path list mirrors kiorex-account `config/domains.json` appLinks.patient and the files served at /.well-known/ (a jest test asserts it).
 * NATIVE REBUILD REQUIRED: adding or changing associatedDomains / intentFilters needs a new native build (EAS or `expo prebuild`); it cannot ship over the air.
 * Verification is NEEDS_HUMAN: the Apple Team ID (APPLE_TEAM_ID) and the Play app-signing SHA-256 must be published in the well-known files (KX-19 section 04).
 */
const LINK_HOST_DEFAULTS = JSON.parse(fs.readFileSync(`${__dirname}/config/link-hosts.default.json`, "utf8")) as { appLinkHost: string };
export const APP_LINK_HOST_DEFAULT: string = LINK_HOST_DEFAULTS.appLinkHost;
/** Android `pathPattern` globs (not regex): `.` any character, `*` repeat. */
export const ANDROID_PATH_PATTERNS = ["/ar/..*/doctor/.*", "/en/..*/doctor/.*", "/ar/..*/clinic/.*", "/en/..*/clinic/.*", "/ar/..*/invite/.*", "/en/..*/invite/.*", "/invite/.*", "/r/.*", "/q/.*", "/appointment/.*", "/a/.*", "/l/.*"] as const;

export function appLinkHost(env: NodeJS.ProcessEnv = process.env): string {
  const h = (env.APP_LINK_HOST ?? APP_LINK_HOST_DEFAULT).trim().toLowerCase();
  return /^[a-z0-9.-]+$/.test(h) ? h : APP_LINK_HOST_DEFAULT; // a host only, never a URL
}
export const iosAssociatedDomains = (host = appLinkHost()) => [`applinks:${host}`];
export const androidIntentFilters = (host = appLinkHost()) => [
  {
    action: "VIEW",
    autoVerify: true,
    data: ANDROID_PATH_PATTERNS.map((pathPattern) => ({ scheme: "https", host, pathPattern })),
    category: ["BROWSABLE", "DEFAULT"],
  },
];

/** Languages declared to iOS (CFBundleLocalizations) and Android (locales_config.xml, the per-app language list). Inline on purpose: Expo's config loader cannot resolve sibling TS modules. */
const flagOn = (v: string | undefined) => v === "1" || v === "true";
export const nativeLanguages = (env: Record<string, string | undefined> = process.env): ("ar" | "en" | "fr" | "es")[] => ["ar", "en", ...(flagOn(env.EXPO_PUBLIC_I18N_FR) ? (["fr"] as const) : []), ...(flagOn(env.EXPO_PUBLIC_I18N_ES) ? (["es"] as const) : [])];

const exists = (p: string) => { try { return fs.existsSync(p); } catch { return false; } };
const pick = (envName: string, local: string): string | undefined => process.env[envName] || (exists(local) ? local : undefined);

export default ({ config }: ConfigContext): ExpoConfig => {
  const profile = process.env.EAS_BUILD_PROFILE ?? process.env.APP_ENV ?? "development";
  const variant = variantFor(process.env.APP_ENV ?? process.env.EAS_BUILD_PROFILE);
  // A non-production build must not be able to reach production services, and the reverse.
  assertEnvironmentIsolation(variant, Object.fromEntries(Object.entries(process.env).filter(([k]) => /^EXPO_PUBLIC_(.*_)?(API|API_URL|ISSUER)$/.test(k))));
  const name = displayName("patient", variant);
  const id = applicationId("patient", variant);
  // Localised launcher name per variant: iOS reads CFBundleDisplayName, Android the `android.app_name` entry.
  // fr and es (programme KIORLY_I18N_FR_ES) are declared natively (CFBundleLocalizations, Android per-app language list, permission strings) ONLY when the
  // build sets EXPO_PUBLIC_I18N_FR / EXPO_PUBLIC_I18N_ES; the default (production) build stays ar + en, so a French device never sees a language the app does not offer yet.
  const nativeLangs = nativeLanguages();
  const locales = Object.fromEntries(nativeLangs.map((l) => [l, { ...JSON.parse(fs.readFileSync(`${__dirname}/src/i18n/infoplist/${l}.json`, "utf8")), CFBundleDisplayName: displayName("patient", variant, l === "ar" ? "ar" : "en"), android: { app_name: displayName("patient", variant, l === "ar" ? "ar" : "en") } }]));
  const icon = variant === "prod" ? config.icon : `./assets/env/icon-${variant}.png`;
  const adaptiveIcon = { ...config.android?.adaptiveIcon, ...(variant === "prod" ? {} : { foregroundImage: `./assets/env/adaptive-icon-${variant}.png` }) };
  const androidFile = pick("GOOGLE_SERVICES_JSON", "./config/firebase/google-services.json");
  const iosFile = pick("GOOGLE_SERVICE_INFO_PLIST", "./config/firebase/GoogleService-Info.plist");
  if (["production", "pilot"].includes(profile) && !process.env.SKIP_FIREBASE_CHECK) {
    const missing = [!androidFile && "GOOGLE_SERVICES_JSON", !iosFile && "GOOGLE_SERVICE_INFO_PLIST"].filter(Boolean);
    if (missing.length) throw new Error(`Production build needs Firebase config files: set ${missing.join(" and ")} (EAS file env vars). See config/firebase/README.md.`);
  }
  const projectId = process.env.EAS_PROJECT_ID ?? (config.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  const plugins = (config.plugins ?? []).map((p) => (Array.isArray(p) ? p : [p, undefined]) as [string, Record<string, unknown> | undefined]).map(([name, opts]) =>
    name === "expo-localization" ? ([name, { ...(opts ?? {}), supportedLocales: { ios: nativeLangs, android: nativeLangs } }] as [string, Record<string, unknown>]) : name === "expo-notifications" ? ([name, { ...(opts ?? {}), defaultChannel: "kiorex-default", enableBackgroundRemoteNotifications: true }] as [string, Record<string, unknown>]) : opts ? ([name, opts] as [string, Record<string, unknown>]) : name,
  );
  return {
    ...config,
    name,
    icon,
    locales,
    slug: config.slug ?? "kiorex",
    ios: { ...config.ios, associatedDomains: iosAssociatedDomains(), bundleIdentifier: id, ...(iosFile ? { googleServicesFile: iosFile } : {}), infoPlist: { ...config.ios?.infoPlist, UIBackgroundModes: ["remote-notification"] } },
    android: { ...config.android, intentFilters: androidIntentFilters(), package: id, adaptiveIcon, ...(androidFile ? { googleServicesFile: androidFile } : {}), permissions: ["POST_NOTIFICATIONS", ...(config.android?.permissions ?? [])] },
    plugins: plugins as ExpoConfig["plugins"],
    ...(process.env.EAS_UPDATES_URL ? { updates: { url: process.env.EAS_UPDATES_URL } , runtimeVersion: { policy: "fingerprint" as const } } : {}),
    extra: { ...config.extra, ...(projectId ? { eas: { projectId } } : {}), appProfile: profile },
  };
};
