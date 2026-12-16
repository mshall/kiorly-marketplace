// Static first screen of the signed-out public pages (home and the information pages): the headline and its sentence paint with the
// stylesheet instead of after ~250 KB of script (phone LCP 3.3 to 4.2 s before, budget 2.5 s). The pages are one document for every path,
// so a small inline script picks the words by URL and puts them in #kx-prerender; main.tsx swaps the live app in (see there).
// No browser needed at build time and no CDN rule per page. The markup carries the same classes as the live page, so the live copy is not
// a larger, and so later, contentful paint.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withCsp } from "./csp.mjs";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (p) => JSON.parse(readFileSync(path.join(web, p), "utf8"));
// signed-out buttons under the headline, so the cards do not move down when the app draws them: one (join) unless listed here (the test holds this to pages.ts)
export const BUTTONS = { doctors: 2, specialties: 2, anatomy: 2, clinics: 2, help: 3, contact: 3 };
const files = { ar: ["ibm-plex-sans-arabic-700", "ibm-plex-sans-arabic-400", "plus-jakarta-sans-400", "plus-jakarta-sans-700"], en: ["plus-jakarta-sans-700", "plus-jakarta-sans-400"] };
const FONTS = { ar: [["700", "IBM Plex Sans Arabic", "\u0627"], ["400", "IBM Plex Sans Arabic", "\u0627"], ["700", "Plus Jakarta Sans", " "], ["400", "Plus Jakarta Sans", " "]], en: [["700", "Plus Jakarta Sans", "a"], ["400", "Plus Jakarta Sans", "a"]] };

/** { ar: { "": [headline, sentence], pharmacy: [headline, sentence, [[card title, card text]]] }, en: {...} } */
export function snapshotWords() {
  return Object.fromEntries(["ar", "en"].map((lang) => {
    const hero = json(`src/i18n/lp.${lang}.json`).hero;
    const pages = json(`src/info/content.${lang}.json`).pages;
    return [lang, { "": [hero.title, hero.subtitle], ...Object.fromEntries(Object.entries(pages).map(([k, v]) => [k, [v.title, v.lead, v.points.map((x) => [x.t, x.b])]])) }];
  }));
}

export function bootScript(words) {
  const data = JSON.stringify(words).replace(/</g, "\\u003c");
  return `<script>(function(){try{for(var i=0;i<sessionStorage.length;i++){if(/^oidc\\.user:/.test(sessionStorage.key(i)||""))return;}}catch(e){}
var m=/^\\/(ar|en)(?:\\/([a-z-]+))?\\/?$/.exec(location.pathname);if(!m)return;var W=${data}[m[1]],s=m[2]||"";if(!Object.prototype.hasOwnProperty.call(W,s))return;
var d=document,r=d.getElementById("root");if(!r||d.getElementById("kx-prerender"))return;var p=d.createElement("div");p.id="kx-prerender";p.setAttribute("aria-busy","true");r.parentNode.insertBefore(p,r);
d.documentElement.classList.add("kx-from-prerender","kx-fonts-wait");
function el(t,c,x){var e=d.createElement(t);e.className=c;if(x)e.textContent=x;return e;}
var shown=false;function show(){if(shown||!p.isConnected)return;shown=true;var home=!s;
var main=el("main","kx-page container py-8"),box=el(home?"div":"header",home?"kx-lp min-w-0 space-y-5 pt-3 sm:space-y-7 lg:max-w-[58%] lg:pt-8":"kx-lp mx-auto max-w-5xl space-y-5");
if(!home)box.appendChild(el("div","h-14"));
box.appendChild(el("h1",home?"kx-lp-display max-w-[16ch] text-balance text-[2rem] leading-[1.1] tracking-tight sm:text-5xl lg:text-[3.5rem]":"kx-lp-display max-w-3xl text-balance text-3xl sm:text-5xl",W[s][0]));
box.appendChild(el("p",home?"max-w-xl text-base leading-relaxed text-muted-foreground sm:text-xl":"max-w-3xl text-lg leading-relaxed text-muted-foreground sm:text-xl",W[s][1]));
main.appendChild(box);
if(!home){var acts=el("div","flex flex-col gap-3 sm:flex-row");for(var n=0;n<(${JSON.stringify(BUTTONS)}[s]||1);n++)acts.appendChild(el("div","min-h-12 sm:w-44"));box.appendChild(acts);
var ul=el("ul","kx-lp mx-auto mt-14 grid max-w-5xl gap-4 sm:grid-cols-2 lg:grid-cols-3");W[s][2].forEach(function(c){var li=el("li","kx-lp-glass space-y-2 p-5");li.appendChild(el("h2","text-lg font-semibold tracking-tight",c[0]));li.appendChild(el("p","text-sm leading-relaxed text-muted-foreground",c[1]));ul.appendChild(li);});main.appendChild(ul);}
p.appendChild(el("div","min-h-16 border-b bg-card"));p.appendChild(main);d.documentElement.classList.remove("kx-fonts-wait");}
setTimeout(show,2000);if(!d.fonts){show();return;}Promise.all(${JSON.stringify(FONTS)}[m[1]].map(function(f){return d.fonts.load(f[0]+' 16px "'+f[1]+'"',f[2]);})).then(show,show);})();</script>`;
}

/** In <head>, first thing: html lang and dir from the URL language (ar, en, fr, es) before the first paint, so there is no direction flip or hydration mismatch. The app sets the same values again once the resolved language is known. */
export function langScript() {
  return `<script>(function(){var m=/^\\/(ar|en|fr|es)(?:\\/|$)/i.exec(location.pathname);if(!m)return;var l=m[1].toLowerCase(),h=document.documentElement;h.lang=l;h.dir=l==="ar"?"rtl":"ltr";})();</script>`;
}

/** In <head>, before the stylesheet has arrived: ask for the two faces the first screen is written in, in the URL's language. */
export function fontScript(words) {
  return `<script>(function(){var m=/^\\/(ar|en)(?:\\/([a-z-]+))?\\/?$/.exec(location.pathname);if(!m||!Object.prototype.hasOwnProperty.call(${JSON.stringify(Object.fromEntries(Object.entries(words).map(([l, w]) => [l, Object.fromEntries(Object.keys(w).map((k) => [k, 1]))])))}[m[1]],m[2]||""))return;
(${JSON.stringify(files)})[m[1]].forEach(function(f){var l=document.createElement("link");l.rel="preload";l.as="font";l.type="font/woff2";l.crossOrigin="anonymous";l.href="/fonts/"+f+".woff2";document.head.appendChild(l);});})();</script>`;
}

export function withSnapshot(html, words, env = {}) {
  if (!html.includes('<div id="root"></div>')) throw new Error("no empty #root to put the first screen before");
  return withCsp(html.replace("<title>", () => `${langScript()}\n    ${fontScript(words)}\n    <title>`).replace('<div id="root"></div>', () => `<div id="root"></div>\n    ${bootScript(words)}`), env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = path.join(web, "dist/index.html");
  const out = withSnapshot(readFileSync(index, "utf8"), snapshotWords(), process.env);
  writeFileSync(index, out);
  console.log(`[boot-snapshot] first screen for ${Object.keys(snapshotWords().en).length} paths, ${(out.length / 1024).toFixed(1)} KB document`);
}
