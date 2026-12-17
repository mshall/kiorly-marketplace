import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
import { gotoSettled, mockApi, pageFacts, signInFixture } from "./harness";

/**
 * Language qualification (FIXTURE_TESTED). fr and es are MACHINE_DRAFT and OFF by default; this spec switches them on only through the build-time
 * rollout flags the dev server is started with (playwright.ux.config.ts). It never claims native quality; it measures layout and document language only.
 * T3 copy stays held: the English fallback must appear for a held key in fr and es.
 */
const ROUTES = ["/home", "/flags", "/fees", "/leads", "/control-center/support", "/reviews", "/kiorly-plans", "/availability"];
const LANGS: Array<{ id: string; dir: "ltr" | "rtl" }> = [{ id: "ar", dir: "rtl" }, { id: "fr", dir: "ltr" }, { id: "es", dir: "ltr" }];

for (const { id, dir } of LANGS) {
  test(`${id}: document language and direction, no page overflow at 1440 and 390, no clipped controls`, async ({ page }) => {
    test.setTimeout(ROUTES.length * 2 * 25_000 + 60_000);
    await signInFixture(page, ["super_admin"], { lang: id });
    const ctl = await mockApi(page, "empty");
    const bad: string[] = [];
    for (const w of [1440, 390]) {
      await page.setViewportSize({ width: w, height: 900 });
      for (const route of ROUTES) {
        await gotoSettled(page, ctl, route);
        const f = await pageFacts(page);
        if (f.lang !== id || f.dir !== dir) bad.push(`${route}: html lang=${f.lang} dir=${f.dir}`);
        if (f.overflowX > 0) bad.push(`${route} @${w}: overflow +${f.overflowX}px ${f.wide.join(" | ")}`);
        const clipped = await page.evaluate(() => [...document.querySelectorAll("main button, main [role=tab], main a[class*=rounded], main .kx-badge, main [data-chip]")]
          .filter((e) => { const h = e as HTMLElement; const cs = getComputedStyle(h); return h.scrollWidth > h.clientWidth + 2 && (cs.overflow === "hidden" || cs.overflowX === "hidden") && cs.textOverflow !== "ellipsis"; })
          .slice(0, 4).map((e) => (e.textContent ?? "").trim().slice(0, 40)));
        for (const c of clipped) bad.push(`${route} @${w}: clipped control "${c}"`);
      }
    }
    expect(bad).toEqual([]);
  });
}

test("held T3 copy: fr and es show the approved English source, not a draft translation", async ({ page }) => {
  for (const id of ["fr", "es"]) {
    await signInFixture(page, ["super_admin"], { lang: id });
    const ctl = await mockApi(page, "empty");
    await gotoSettled(page, ctl, "/commissions");
    const title = (await page.locator("main h1").first().innerText()).trim();
    const draft = JSON.parse(readFileSync(path.resolve(here, `../../src/i18n/${id}/commissions.json`), "utf8")).commissions.title as string;
    const source = JSON.parse(readFileSync(path.resolve(here, "../../src/i18n/commissions.json"), "utf8")).en.commissions.title as string;
    expect(draft).not.toBe(source); // a French or Spanish draft exists on disk ...
    expect(title).toBe(source);     // ... but the page shows the approved English source until native review

    await page.unroute(/\/api\/|\/v1\//);
  }
});
