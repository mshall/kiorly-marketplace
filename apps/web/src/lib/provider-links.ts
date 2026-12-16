/**
 * Provider-led acquisition links (Depth Master V3, section 11). A provider shares ONE public profile URL, on a poster QR, a message, a widget
 * or a printed card. The only thing added to the public page address is the channel the link was shared on, from a closed list. A link that
 * reaches a person never carries a name, contact detail, appointment, queue position, result or any clinical attribute: those open only
 * after sign-in, from a one-time token the patient app resolves (transactional messages, not these links). This file builds and checks the
 * public kind only and has no network or storage access.
 */
import { MARKETING_PROPS } from "@/lib/marketing-events";

/** The channels a provider-led link can declare (the same closed list the marketing analytics allowlist accepts). */
export const LINK_CHANNELS = MARKETING_PROPS.channel!.filter((c) => c !== "organic" && c !== "paid") as readonly string[];
export type LinkChannel = "provider_link" | "qr" | "widget" | "referral";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MARKET = /^[a-z]{2}$/;

/** https://host/{ar|en|fr|es}/{market}/doctor/{slug}?ch=qr. Throws on anything that is not a plain public profile (no free text can enter the address). */
export function providerBookingUrl(origin: string, lang: "ar" | "en" | "fr" | "es", market: string, slug: string, channel: LinkChannel = "provider_link"): string {
  const o = new URL(origin);
  if (o.protocol !== "https:" && o.hostname !== "localhost") throw new Error("link origin must be https");
  if (!MARKET.test(market.toLowerCase()) || !SLUG.test(slug)) throw new Error("not a public profile address");
  if (!LINK_CHANNELS.includes(channel)) throw new Error("unknown channel");
  return `${o.origin}/${lang}/${market.toLowerCase()}/doctor/${slug}?ch=${channel}`;
}

/** The channel a visitor arrived on, from the address's query string; anything else (or nothing) is "organic". Never read from free text. */
export function channelFromSearch(search: string): LinkChannel | "organic" {
  const v = new URLSearchParams(search).get("ch");
  return v && (LINK_CHANNELS as readonly string[]).includes(v) ? (v as LinkChannel) : "organic";
}

/** True only for a link that is safe to put on a poster, a QR or a public message: https, no credentials, no fragment, and the only query key is `ch`. */
export function isPublicShareLink(raw: string): boolean {
  let u: URL; try { u = new URL(raw); } catch { return false; }
  if ((u.protocol !== "https:" && u.hostname !== "localhost") || u.username || u.password || u.hash) return false;
  const keys = [...u.searchParams.keys()];
  return keys.every((k) => k === "ch") && keys.length <= 1 && /^\/(ar|en|fr|es)\/[a-z]{2}\/doctor\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(u.pathname);
}

/** First-touch channel for this browser session (kept only in sessionStorage, as one of the closed values): later pages of the visit keep the channel the link declared. */
export function sessionChannel(search: string = typeof location === "undefined" ? "" : location.search): LinkChannel | "organic" {
  try {
    const fresh = channelFromSearch(search);
    if (fresh !== "organic") { sessionStorage.setItem("kx.ch", fresh); return fresh; }
    const kept = sessionStorage.getItem("kx.ch");
    return kept && (LINK_CHANNELS as readonly string[]).includes(kept) ? (kept as LinkChannel) : "organic";
  } catch { return channelFromSearch(search); }
}
