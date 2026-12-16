// Link-preview head for the SPA shell, one language at a time. Pure string functions (no fs, no DOM) shared by share-shells.mjs, info-shells.mjs and
// the unit tests. Link-preview crawlers (WhatsApp, Telegram, X, Facebook, LinkedIn, Slack) do not run JavaScript, so the language of a shared link
// has to be in the HTML the edge serves. The language comes from the URL: the first path segment (/ar, /en) is the convention the SPA already uses
// (src/i18n/langRoute.ts); `?lang=ar|en` on an unprefixed link is redirected to that convention by the edge function (edge/spa-rewrite.js).
export const LANGS = ["ar", "en"];
export const LOCALE = { ar: "ar_AR", en: "en_US" };
export const DIR = { ar: "rtl", en: "ltr" };

/** Home share copy, kept equal to src/i18n/shareMeta.ts (a unit test compares them). */
export const HOME_COPY = {
  ar: {
    title: "كيورلي | احجز طبيبًا موثّقًا ومواعيد حقيقية",
    description: "كيورلي: احجز موعدًا مع طبيب موثّق، شاهد المواعيد الحقيقية من جدول العيادة والسعر قبل الحجز. أطباء وعيادات ومعامل وصيدليات وزيارات فيديو في مكان واحد — مصر والشرق الأوسط.",
    ogTitle: "كيورلي | طبيب موثّق · موعد حقيقي · السعر قبل الحجز",
    ogDescription: "اعثر على أطباء وعيادات موثّقة، شاهد المواعيد المتاحة من جدول العيادة نفسها، واعرف الرسوم قبل أن تحجز. رعاية أوضح للمرضى في مصر.",
    imageAlt: "كيورلي: أطباء موثّقون، مواعيد حقيقية، والسعر ظاهر مسبقًا",
    keywords: "كيورلي, حجز طبيب, موعد عيادة, طبيب موثّق, مواعيد حقيقية, حجز أونلاين, عيادات مصر, معامل, صيدليات, زيارة فيديو",
  },
  en: {
    title: "Kiorly | Book verified doctors with real slots",
    description: "Kiorly: find verified doctors and clinics, see real availability from the clinic schedule, and know the fee before you book. Doctors, labs, pharmacies and video visits in one place — Egypt and the Middle East.",
    ogTitle: "Kiorly | Verified doctors · Real slots · Fee upfront",
    ogDescription: "Find verified doctors and clinics, see open slots from the clinic’s own schedule, and know the fee before you book. Clearer care booking for patients in Egypt.",
    imageAlt: "Kiorly: verified doctors, real slots, the fee shown upfront",
    keywords: "Kiorly, book a doctor, clinic appointment, verified doctor, real availability, online booking, Egypt clinics, labs, pharmacies, video visit",
  },
};

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const setTag = (out, attr, key, content) => {
  const re = new RegExp(`<meta\\s+${attr}="${key}"[^>]*>`, "i");
  const tag = `<meta ${attr}="${key}" content="${esc(content)}" />`;
  return re.test(out) ? out.replace(re, () => tag) : out.replace("</head>", () => `    ${tag}\n  </head>`);
};

/**
 * Rewrites the head of the built index.html for one language and one page.
 * `url` is the canonical and og:url (absolute); `alternates` maps hreflang (ar, en, x-default) to absolute URLs.
 * `desc` is the short meta description; `ogDesc` defaults to it. Every tag is replaced (never duplicated), so the document stays valid.
 */
export function localizeHead(html, { lang, title, desc, ogTitle = title, ogDesc = desc, imageAlt, keywords, url, alternates, robots }) {
  const other = lang === "ar" ? "en" : "ar";
  let out = html;
  out = out.replace(/<html\b[^>]*>/, () => `<html lang="${lang}" dir="${DIR[lang]}">`);
  out = out.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`);
  if (robots) out = setTag(out, "name", "robots", robots);
  out = setTag(out, "name", "description", desc);
  if (keywords) out = setTag(out, "name", "keywords", keywords);
  else out = out.replace(/\s*<meta name="keywords"[^>]*>/, "");
  out = setTag(out, "property", "og:title", ogTitle);
  out = setTag(out, "property", "og:description", ogDesc);
  out = setTag(out, "property", "og:url", url);
  out = setTag(out, "property", "og:locale", LOCALE[lang]);
  if (imageAlt) out = setTag(out, "property", "og:image:alt", imageAlt);
  out = setTag(out, "name", "twitter:title", ogTitle);
  out = setTag(out, "name", "twitter:description", ogDesc);
  out = out.replace(/<meta property="og:locale:alternate"[^>]*>/, () => `<meta property="og:locale:alternate" content="${LOCALE[other]}" data-kx-alt="${LOCALE[other]}" />`);
  out = out.replace(/<link rel="canonical"[^>]*>/g, "").replace(/<link rel="alternate" hreflang[^>]*>/g, "");
  const links = [`<link rel="canonical" href="${url}" />`, ...Object.entries(alternates).map(([h, href]) => `<link rel="alternate" hreflang="${h}" href="${href}" />`)];
  return out.replace("</head>", () => `    ${links.join("\n    ")}\n  </head>`);
}
