// Language-aware link-preview shells for every public SPA link that is not an information page (those are info-shells.mjs) and not a language home
// (share-shells.mjs). One shell per language and link family: tokens, invitations, profile and search links, sign-in and welcome.
//
// Privacy: the shell is generic. A link with a token (/visit-status/:token, /review/:token, /wallet/shared/:token, /invite/:code ...) never puts the
// token, a name or any record in the preview: the canonical and og:url are the language home, robots is noindex, nofollow. Nothing here is a claim:
// the sentences only describe what the page is for. The copy is Arabic and English, written once here.
import { HOME_COPY, localizeHead, LANGS } from "./share-head.mjs";

/** key, the path after /{lang} that belongs to the family (regex source), copy. The same regex sources sit in edge/spa-rewrite.js (a unit test compares them). */
export const FAMILIES = [
  { key: "signin", rest: "^/signin$",
    ar: ["تسجيل الدخول | كيورلي", "سجّل الدخول إلى حسابك في كيورلي لتحجز وتتابع مواعيدك."],
    en: ["Sign in | Kiorly", "Sign in to your Kiorly account to book and follow your appointments."] },
  { key: "welcome", rest: "^/welcome$",
    ar: ["مرحبًا بك في كيورلي", "سجّل الدخول للمتابعة إلى كيورلي."],
    en: ["Welcome to Kiorly", "Sign in to continue to Kiorly."] },
  { key: "visit", rest: "^/visit-status/[^/]+$",
    ar: ["حالة الزيارة | كيورلي", "تابع حالة زيارتك على كيورلي. افتح الرابط لمعرفة آخر تحديث."],
    en: ["Visit status | Kiorly", "Follow the status of your visit on Kiorly. Open the link for the latest update."] },
  { key: "review", rest: "^/(review/[^/]+|rate/[^/]+/[^/]+)$",
    ar: ["قيّم زيارتك | كيورلي", "أخبرنا كيف كانت زيارتك على كيورلي."],
    en: ["Rate your visit | Kiorly", "Tell us how your visit went on Kiorly."] },
  { key: "survey", rest: "^/survey/[^/]+$",
    ar: ["استبيان قصير | كيورلي", "أجب عن بضعة أسئلة حول تجربتك مع كيورلي."],
    en: ["Short survey | Kiorly", "Answer a few questions about your experience with Kiorly."] },
  { key: "shared", rest: "^/wallet/shared/[^/]+$",
    ar: ["رابط مُشارَك | كيورلي", "شاركك أحدهم رابطًا على كيورلي. سجّل الدخول للمتابعة."],
    en: ["Shared link | Kiorly", "Someone shared a link with you on Kiorly. Sign in to continue."] },
  { key: "invite", rest: "^(/[a-z]{2})?/invite/[^/]+$",
    ar: ["دعوة إلى كيورلي", "وصلتك دعوة للانضمام إلى كيورلي. افتح الرابط للمتابعة."],
    en: ["You are invited to Kiorly", "You have been invited to join Kiorly. Open the link to continue."] },
  { key: "activate", rest: "^(/[a-z]{2})?/activate/[^/]+$",
    ar: ["فعّل حسابك في كيورلي", "افتح الرابط لإكمال تفعيل حسابك في كيورلي."],
    en: ["Activate your Kiorly account", "Open the link to finish activating your Kiorly account."] },
  { key: "profile", rest: "^/((doctors|professionals)/[^/]+|providers/[^/]+/[^/]+)$",
    ar: ["ملف مقدّم الرعاية | كيورلي", "اطّلع على ملف مقدّم الرعاية على كيورلي، وشاهد المواعيد المتاحة والرسوم ثم احجز."],
    en: ["Provider profile | Kiorly", "See a provider's profile on Kiorly, check the open times and the fee, then book."] },
  { key: "partner", rest: "^/medical-travel/p/[^/]+$",
    ar: ["ملف شريك | كيورلي", "اطّلع على ملف هذا الشريك على كيورلي."],
    en: ["Partner profile | Kiorly", "See this partner's profile on Kiorly."] },
  { key: "search", rest: "^/(search|services|professionals)$",
    ar: ["ابحث عن الرعاية | كيورلي", "ابحث عن الأطباء والعيادات والمعامل والصيدليات على كيورلي، وشاهد المواعيد المتاحة قبل أن تحجز."],
    en: ["Find care | Kiorly", "Search doctors, clinics, labs and pharmacies on Kiorly and see open times before you book."] },
];

export const familyFile = (lang, key) => (key === "signin" || key === "welcome" ? `prerender/${lang}/${key}.html` : `prerender/${lang}/share-${key}.html`);

/** Alternates of a language home: both languages and x-default (the Arabic default). */
export const homeAlternates = (origin) => ({ ar: `${origin}/ar`, en: `${origin}/en`, "x-default": `${origin}/ar` });

/** Pure: the head of one family shell. Canonical is the language home (never the tokenised URL), robots noindex. */
export function familyShell(html, { lang, family, origin }) {
  const [title, desc] = family[lang];
  const home = HOME_COPY[lang];
  return localizeHead(html, { lang, title, desc, imageAlt: home.imageAlt, url: `${origin}/${lang}`, alternates: homeAlternates(origin), robots: "noindex, nofollow" });
}

/** Pure: the language home shell (the share shell served for /ar and /en and as the fallback for every other prefixed SPA path). */
export function homeShell(html, { lang, origin }) {
  const h = HOME_COPY[lang];
  return localizeHead(html, { lang, title: h.title, desc: h.description, ogTitle: h.ogTitle, ogDesc: h.ogDescription, imageAlt: h.imageAlt, keywords: h.keywords, url: `${origin}/${lang}`, alternates: homeAlternates(origin) });
}

/** Every file this module writes: { "prerender/en/home.html": html, ... }. */
export function buildShareFiles(html, origin) {
  const files = {};
  for (const lang of LANGS) {
    files[`prerender/${lang}/home.html`] = homeShell(html, { lang, origin });
    for (const family of FAMILIES) files[familyFile(lang, family.key)] = familyShell(html, { lang, family, origin });
  }
  return files;
}
