import type { SearchParams } from "@/api/types";
import { heldQuery, holdQuery } from "./privateQuery";

export function parseSearch(sp: URLSearchParams): SearchParams {
  const n = (k: string) => (sp.get(k) ? Number(sp.get(k)) : undefined);
  const sort = sp.get("sort") as SearchParams["sort"] | null;
  return {
    q: sp.get("q") ?? heldQuery(sp.get("qk")), specialty: sp.get("specialty") ?? undefined, subSpecialty: sp.get("subSpecialty") ?? undefined, governorate: sp.get("governorate") ?? undefined, minFee: n("minFee"), area: sp.get("area") ?? undefined,
    gender: (sp.get("gender") as SearchParams["gender"]) ?? undefined, language: sp.get("language") ?? undefined,
    sort: sort ?? "earliest", maxFee: n("maxFee"), minRating: n("minRating"), acceptsDeposit: sp.get("acceptsDeposit") === "true" || undefined,
    availableWithinDays: n("availableWithinDays"), page: n("page") ?? 1,
    careType: (sp.get("careType") as SearchParams["careType"]) ?? undefined, serviceLocation: (sp.get("serviceLocation") as SearchParams["serviceLocation"]) ?? undefined, district: sp.get("district") ?? undefined, lat: n("lat"), lng: n("lng"),
    svc: (["lab", "imaging", "pharmacy"] as const).find((v) => v === sp.get("svc")), ins: sp.get("ins") === "1" || undefined, open: sp.get("open") === "1" || undefined, ask: (["brain", "spine"] as const).find((v) => v === sp.get("ask")),
  };
}

export function toQuery(p: SearchParams): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === "" || v === false || (k === "page" && v === 1) || (k === "sort" && v === "earliest")) continue;
    if (k === "q") { sp.set("qk", holdQuery(String(v))); continue; } // the words stay in this tab, not in the URL
    sp.set(k, k === "ins" || k === "open" ? "1" : String(v));
  }
  return sp;
}

export const activeFilterCount = (p: SearchParams) =>
  [p.area, p.maxFee, p.minFee, p.governorate, p.subSpecialty, p.gender, p.language, p.minRating, p.acceptsDeposit, p.availableWithinDays, p.serviceLocation, p.district].filter((v) => v !== undefined && v !== "" && v !== false).length;
