#!/usr/bin/env node
/**
 * Aggregates the per-role crawl evidence (Docs/recovery/evidence/B/<role>.json) into deduplicated defect CANDIDATES.
 * Candidates still need a human reproduction before they enter Docs/recovery/defects/B.md.
 *   node tools/feature-inventory/analyze-crawl.mjs [evidenceDir]
 */
import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(process.argv[2] ?? new URL("../../Docs/recovery/evidence/B", import.meta.url).pathname);
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("hosted-") && !f.startsWith("crawl-summary"));
const cands = new Map(); // key -> {type, route, detail, roles:Set}
const add = (type, route, detail, role, extra = {}) => { const k = `${type}|${route}|${detail}`; const c = cands.get(k) ?? { type, route, detail, roles: new Set(), ...extra }; c.roles.add(role); cands.set(k, c); };
const stats = { roles: 0, routeVisits: 0, allowVisits: 0, denyProbes: 0, sidebarClicks: 0, tabClicks: 0, backForward: 0 };
const dataPoverty = {};

for (const f of files) {
  const ev = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); const role = ev.role; stats.roles++;
  for (const r of ev.results) {
    if (r.kind === "entry") { if (r.expectedEntry && r.finalPath !== r.expectedEntry) add("entry_redirect_mismatch", "/", `expected ${r.expectedEntry} got ${r.finalPath}`, role); if (r.stillLoading) add("infinite_loading", "/", "entry stays loading", role); continue; }
    stats.routeVisits++;
    const v = r.view ?? {}; const col = r.collected ?? { console: [], pageErrors: [], failed: [], badResponses: [] };
    if (r.expect === "deny") {
      stats.denyProbes++;
      if (!v.noAccess) add("deny_probe_not_denied", r.route, `renders ${v.path} h1="${v.h1}" instead of no-access`, role);
      continue;
    }
    stats.allowVisits++;
    if (r.crashed) { add("navigation_crashed", r.route, r.crashed, role); continue; }
    if (v.noAccess) add("authorized_route_shows_no_access", r.route, "inventory says this role may open it; the page renders the no-access panel", role);
    const wantPath = r.url;
    if (v.path && v.path.split("?")[0] !== wantPath && !v.noAccess) add("unexpected_redirect", r.route, `${wantPath} -> ${v.path}`, role);
    if (r.stillLoading) add("infinite_loading", r.route, (r.loadingSignals ?? []).join(","), role);
    if (v.errorState) add("error_state_shown", r.route, `alerts: ${(v.alerts ?? []).join(" | ").slice(0, 160)}`, role);
    if (v.unavailable) add("feature_unavailable_shown", r.route, "page renders the 'temporarily unavailable' state", role);
    if (!v.h1 && !v.noAccess && !v.unavailable) add("missing_page_heading", r.route, `no h1 (h2="${v.h2}")`, role);
    if (v.rawKeys?.length) add("raw_i18n_key_rendered", r.route, v.rawKeys.join(", "), role);
    if (v.suspectKeys?.length) add("raw_metric_or_i18n_key_like_text", r.route, v.suspectKeys.join(", "), role);
    if (v.badTokens?.length) add("bad_value_token_rendered", r.route, v.badTokens.join(", "), role);
    if (v.kiorexText?.length) add("legacy_kiorex_visible", r.route, v.kiorexText.join(" | ").slice(0, 200), role);
    if (v.kiorexAttrs?.length) add("legacy_kiorex_attribute", r.route, v.kiorexAttrs.join(" | ").slice(0, 200), role);
    if (v.brokenImages?.length) add("broken_image", r.route, v.brokenImages.join(" | "), role);
    for (const b of col.badResponses) {
      if (!b.api) { add("broken_asset", r.route, `${b.status} ${b.path}`, role); continue; }
      const kind = b.status === 403 && b.code === "FEATURE_DISABLED" ? "api_feature_disabled" : b.status === 403 ? "api_forbidden_for_authorized_role" : b.status === 404 ? "api_404_on_load" : b.status === 401 ? "api_401_on_load" : b.status >= 500 ? "api_5xx_on_load" : "api_4xx_on_load";
      add(kind, r.route, `${b.method} ${b.path} ${b.status}${b.code ? " " + b.code : ""}`, role);
    }
    for (const x of col.failed) add("network_request_failed", r.route, `${x.url} ${x.error}`, role);
    for (const e of col.pageErrors) add("page_js_error", r.route, e, role);
    for (const c of col.console) if (c.type === "error" && !/^Failed to load resource/.test(c.text)) add("console_error", r.route, c.text.replace(/\s+/g, " ").slice(0, 200), role);
    if (r.reload && !r.reload.sameIdentity) add("deep_link_reload_mismatch", r.route, `${v.path}/${v.h1} -> ${r.reload.path}/${r.reload.h1}${r.reload.noAccess ? " (no-access)" : ""}`, role);
    if (r.reload?.stillLoading) add("infinite_loading_after_reload", r.route, "reload stays loading", role);
    for (const t of r.tabs ?? []) {
      stats.tabClicks++;
      if (!t.clicked) add("tab_not_clickable", r.route, t.label, role);
      else {
        if (t.errorState) add("tab_error_state", r.route, t.label, role);
        if (t.stillLoading) add("tab_infinite_loading", r.route, t.label, role);
        if (t.collected?.pageErrors?.length) add("tab_page_error", r.route, `${t.label}: ${t.collected.pageErrors[0]}`, role);
        for (const b of t.collected?.badResponses ?? []) if (b.api && !(b.status === 403 && b.code === "FEATURE_DISABLED")) add("tab_api_error", r.route, `${t.label}: ${b.method} ${b.path} ${b.status}${b.code ? " " + b.code : ""}`, role);
        if (t.selected === "false") add("tab_click_does_not_select", r.route, t.label, role);
      }
    }
    const pov = dataPoverty[r.route] ?? (dataPoverty[r.route] = { visits: 0, empty: 0, noRows: 0, zeros: 0, dashes: 0, textLen: [] });
    pov.visits++; if (v.emptyState) pov.empty++; if (v.rows === 0) pov.noRows++; pov.zeros += v.zeroTokens ?? 0; pov.dashes += v.dashTokens ?? 0; pov.textLen.push(v.textLen ?? 0);
  }
  for (const b of ev.backForward ?? []) { stats.backForward++; if (b.crashed) add("back_forward_crashed", `${b.a} -> ${b.b}`, b.crashed, role); else { if (!b.backOk) add("back_navigation_wrong_page", `${b.a} -> ${b.b}`, `back landed on ${b.backPath}${b.backNoAccess ? " (no-access)" : ""}`, role); if (!b.fwdOk) add("forward_navigation_wrong_page", `${b.a} -> ${b.b}`, `forward landed on ${b.fwdPath}`, role); } }
  for (const s of ev.sidebar ?? []) {
    if (s.crashed) { add("sidebar_crashed", s.workspace, s.crashed, role); continue; }
    if (!s.offered) continue;
    for (const m of s.missingFromSidebar ?? []) add("sidebar_missing_expected_item", `${s.workspace}:${m}`, "inventory expects it, sidebar does not render it", role);
    for (const m of s.unexpectedInSidebar ?? []) add("sidebar_unexpected_item", `${s.workspace}:${m}`, "sidebar renders it but the inventory model does not allow this role", role);
    for (const c of s.clicks ?? []) {
      stats.sidebarClicks++;
      if (!c.arrived) add("sidebar_click_wrong_destination", c.href, `landed on ${c.finalPath}`, role);
      if (c.noAccess) add("sidebar_item_opens_no_access", c.href, `${s.workspace}: visible nav item opens the no-access panel`, role);
      if (c.errorState) add("sidebar_item_opens_error", c.href, s.workspace, role);
      if (c.stillLoading) add("sidebar_item_infinite_loading", c.href, s.workspace, role);
    }
  }
}

const out = [...cands.values()].map((c) => ({ ...c, roles: [...c.roles].sort(), roleCount: c.roles.size }));
const byType = {}; for (const c of out) byType[c.type] = (byType[c.type] ?? 0) + 1;
const poverty = Object.entries(dataPoverty).map(([route, p]) => ({ route, visits: p.visits, emptyStateShare: +(p.empty / p.visits).toFixed(2), noRowsShare: +(p.noRows / p.visits).toFixed(2), meanTextLen: Math.round(p.textLen.reduce((a, b) => a + b, 0) / p.textLen.length) })).sort((a, b) => a.meanTextLen - b.meanTextLen);
fs.writeFileSync(path.join(dir, "crawl-summary.json"), JSON.stringify({ stats, byType, candidates: out.sort((a, b) => a.type.localeCompare(b.type) || a.route.localeCompare(b.route)), dataPoverty: poverty }, null, 1) + "\n");
console.log(JSON.stringify({ stats, byType }, null, 1));
