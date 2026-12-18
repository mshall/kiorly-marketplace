import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Source-level UX gates (WS-E). Heuristics, kept deliberately simple; the allow-lists name what is owned elsewhere or consciously exempt. */
const SRC = path.resolve(__dirname, "..");
const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (["__tests__", "test", "node_modules"].includes(e.name) ? [] : walk(path.join(d, e.name))) : /\.tsx$/.test(e.name) ? [path.join(d, e.name)] : []));
/** Index of the `>` that closes a JSX opening tag (braces and quotes respected, so `=>` inside an attribute does not end it). */
function tagEnd(s: string, from: number): number {
  let depth = 0, q: string | null = null;
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (q) { if (c === q && s[i - 1] !== "\\") q = null; } else if (c === '"' || c === "'" || c === "`") q = c; else if (c === "{") depth++; else if (c === "}") depth--; else if (c === ">" && depth === 0 && s[i - 1] !== "=") return i;
  }
  return s.length;
}
const rel = (f: string) => path.relative(SRC, f).replaceAll("\\", "/");

describe("WS-E: an action button is disabled while its request is in flight (no double submit)", () => {
  // Owned by Workstream A (payment integration and payments operations screens); they carry the same gate in A's own change.
  const OWNED_ELSEWHERE = ["pages/PayOpsPage.tsx", "pages/ChannelConfigPage.tsx", "pages/PaymentsConnectionPage.tsx", "pages/pay-control/GovernancePage.tsx"];
  it("onClick={() => x.mutate(...)} sits in a tag that also reads x.isPending", () => {
    const bad: string[] = [];
    for (const f of walk(path.join(SRC, "pages"))) {
      if (OWNED_ELSEWHERE.includes(rel(f))) continue;
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((l, i) => {
        const m = l.match(/onClick=\{\(\) => ([\w.]+)\.mutate(?:Async)?\(/);
        if (!m) return;
        const base = m[1]!;
        const ctx = lines.slice(Math.max(0, i - 6), i + 8).join(" ");
        if (new RegExp(`${base.replace(/\./g, "\\.")}\\.(isPending|isLoading)`).test(ctx) || /busy|pending/i.test(ctx) && /disabled/.test(ctx)) return;
        bad.push(`${rel(f)}:${i + 1} ${base}`);
      });
    }
    expect(bad).toEqual([]);
  });
});

describe("WS-E: form controls that rely on a placeholder also carry an accessible name", () => {
  it("no placeholder-only input, select or textarea in the Control Center pages", () => {
    const bad: string[] = [];
    for (const f of walk(path.join(SRC, "pages")).filter((x) => /ControlCenter[A-Za-z]*Page\.tsx$/.test(x))) {
      const s = readFileSync(f, "utf8");
      for (const m of s.matchAll(/<(input|select|textarea)\b/g)) {
        const attrs = s.slice(m.index!, tagEnd(s, m.index! + m[0].length));
        if (!/placeholder=/.test(attrs) && m[1] !== "select") continue;
        if (/aria-label|aria-labelledby|\bid=|type="(hidden|checkbox|radio)"/.test(attrs)) continue;
        const before = s.slice(Math.max(0, m.index! - 300), m.index);
        if (before.lastIndexOf("<label") > before.lastIndexOf("</label")) continue;
        bad.push(`${rel(f)}:${s.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("WS-E: no raw English left in accessible names of shared controls", () => {
  it("dialog and sheet close buttons are translated", () => {
    for (const f of ["components/ui/dialog.tsx", "components/ui/sheet.tsx"]) expect(readFileSync(path.join(SRC, f), "utf8")).not.toMatch(/sr-only">Close</);
  });
  it("the loader label is translated", () => { expect(readFileSync(path.join(SRC, "components/PulseLine.tsx"), "utf8")).not.toMatch(/sr-only">Loading</); });
});

describe("Flags: nobody types a value that has a finite or known set (founder request, 18 Dec 2026)", () => {
  const FLAG_FILES = ["pages/FlagsPage.tsx", "pages/flags/ToggleDialog.tsx", "pages/flags/GateDialog.tsx", "pages/flags/TicketsTab.tsx", "pages/flags/shared.tsx", "components/SearchSelect.tsx"];
  /** Inputs that remain by necessity. Anything else in these files must be a select, a date/time picker or read-only. */
  const TYPED_BY_NECESSITY: Record<string, string> = {
    "f-q": "free search over flag keys (a filter, nothing is stored)",
    "tg-note": "optional free note next to a preset reason",
    "tg-ticket-text": "a tracker reference that has no registry here (validated, example shown)",
    "tk-ref": "optional external reference URL of any kind (validated, example shown)",
    "ga-doc": "document link of the all-flags gate route, which still requires one (validated, example shown)",
  };
  const inputs = (src: string) => [...src.matchAll(/<Input\b/g)].map((m) => src.slice(m.index!, tagEnd(src, m.index! + m[0].length)));
  it("every <Input> in the flag screens is a picker, read-only, a search box or on the documented list", () => {
    const bad: string[] = [];
    for (const f of FLAG_FILES) {
      for (const attrs of inputs(readFileSync(path.join(SRC, f), "utf8"))) {
        if (/type="(date|datetime-local)"|readOnly/.test(attrs)) continue;
        const id = attrs.match(/\bid="([^"]+)"/)?.[1] ?? "";
        if (id in TYPED_BY_NECESSITY || /role="combobox"/.test(attrs)) continue;
        bad.push(`${f}: ${id || attrs.slice(0, 60)}`);
      }
    }
    expect(bad).toEqual([]);
  });
  it("the dialogs live in pages/flags and the page does not redefine them", () => {
    const page = readFileSync(path.join(SRC, "pages/FlagsPage.tsx"), "utf8");
    expect(page).toMatch(/from "\.\/flags\/ToggleDialog"/); expect(page).toMatch(/from "\.\/flags\/GateDialog"/);
    expect(page).not.toMatch(/function (ToggleDialog|GateDialog)\b/);
  });
  it("no free-text scope id, market code, gate id or approver input remains", () => {
    const all = FLAG_FILES.map((f) => readFileSync(path.join(SRC, f), "utf8")).join("\n");
    for (const id of ["tg-sid", "g-ap", "g-on", "g-doc"]) expect(all).not.toContain(`id="${id}"`);
    expect(all).not.toMatch(/maxLength=\{2\}/); // the 2-letter market box
  });
  it("a gate dialog submit never sends a documentUrl and a toggle submit guards double clicks", () => {
    expect(readFileSync(path.join(SRC, "pages/flags/GateDialog.tsx"), "utf8")).not.toMatch(/documentUrl/);
    for (const f of ["pages/flags/ToggleDialog.tsx", "pages/flags/GateDialog.tsx", "pages/flags/TicketsTab.tsx"]) expect(readFileSync(path.join(SRC, f), "utf8")).toMatch(/useSubmitLock/);
  });
});
