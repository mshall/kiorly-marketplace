import { useEffect, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Globe } from "lucide-react";
import { useMarkets } from "@/api/services";
import { getMarket, setMarket, subscribeMarket } from "@/lib/market";
import { fixedMarket, shouldShowMarketSelector } from "@/lib/marketVisibility";

export const regionName = (code: string, lang: string) => { try { return new Intl.DisplayNames([lang], { type: "region" }).of(code.toUpperCase()) ?? code; } catch { return code; } };

export const useMarket = () => useSyncExternalStore(subscribeMarket, getMarket, getMarket);

/** Country picker driven by GET /markets?all=true. A market is selectable only when market.<cc>.live is effective (launch-locked, ADR-024).
 *  Hidden (renders nothing, no label, no gap) unless more than one market is live; with one market the value is fixed (see lib/marketVisibility). */
export function MarketSelector() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const market = useMarket();
  const { data } = useMarkets();
  const markets = data?.length ? data : [{ code: "EG", live: true, flag: "market.eg.live", state: "LIVE" }];
  const show = shouldShowMarketSelector(markets);
  const fixed = fixedMarket(markets);
  useEffect(() => { if (!show && data && market !== fixed) setMarket(fixed); }, [show, data, market, fixed]);
  if (!show) return null;
  const options = markets.some((m) => m.code === market) ? markets : [...markets, { code: market, live: false, flag: `market.${market.toLowerCase()}.live`, state: "AWAITING_GATE" }];
  return (
    <label className="inline-flex min-h-11 items-center gap-1.5 text-sm">
      <Globe className="hidden h-4 w-4 text-muted-foreground sm:block" aria-hidden="true" />
      <span className="sr-only">{t("market.label")}</span>
      <select value={market} data-testid="market-select" onChange={(e) => { setMarket(e.target.value); void qc.invalidateQueries(); }} className="h-10 rounded-xl border border-input bg-card ps-3 pe-8 text-sm">
        {options.map((m) => <option key={m.code} value={m.code} disabled={!m.live && m.code !== market}>{regionName(m.code, i18n.language)}{m.live ? "" : ` — ${t("market.soon")}`}</option>)}
      </select>
    </label>
  );
}

const LIVE_KEY = "kx.market.wasLive";
const wasLive = (code: string) => { try { return localStorage.getItem(LIVE_KEY) === code; } catch { return false; } };

/** Shown when the chosen market is not live (market.<cc>.live OFF or awaiting gate): browsing works, booking is paused.
 *  Markets are launch-locked by default, so the strip holds its space while the list loads and the page does not jump when it appears.
 *  On the guest home the landing page owns the single notice (03.3 / T01): hide this strip there so a pause banner and pilot chip never paint together. */
export function MarketNotLiveBanner() {
  const { t, i18n } = useTranslation();
  const market = useMarket();
  const { pathname } = useLocation();
  const { data, isError } = useMarkets();
  const live = !!data?.find((x) => x.code === market)?.live;
  const homeOwnsNotice = pathname === "/" || /^\/(ar|en|fr|es)\/?$/.test(pathname);
  useEffect(() => {
    if (!data) return;
    try { if (live) localStorage.setItem(LIVE_KEY, market); else localStorage.removeItem(LIVE_KEY); } catch { /* storage blocked: the space is held next time */ }
  }, [data, live, market]);
  if (homeOwnsNotice || live || (!data && (isError || wasLive(market)))) return null;
  const known = !!data;
  return <div role={known ? "status" : undefined} aria-hidden={known ? undefined : true} className={`border-b bg-warning-soft px-4 py-2 text-center text-sm text-warning${known ? "" : " invisible"}`} data-testid={known ? "market-not-live" : "market-pending"}>{t("market.notLive", { country: regionName(market, i18n.language) })}</div>;
}
