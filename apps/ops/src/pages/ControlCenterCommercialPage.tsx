import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";

type Sim = {
  mode: string;
  currency: string;
  deltaMrrMinor: number;
  estimatedCommissionMinor: number;
  notes: string[];
  assumptions?: string[];
  saas?: {
    recognizedMrrMinor: number;
    grossMrrMinor: number;
    deltaMrrMinor: number;
  };
  marketplace?: {
    completedGmvMinor: number;
    netCommissionMinor: number;
    commissionEngine: string;
    completedCount: number;
  };
  ecosystem?: {
    combinedPlatformTakeMinor: number;
    saasRecognizedMrrMinor: number;
    marketplaceNetCommissionMinor: number;
    marketplaceCompletedGmvMinor: number;
  };
};

export default function ControlCenterCommercialPage() {
  const { t } = useTranslation();
  const [currency, setCurrency] = useState("EGP");
  // SaaS — operator-entered inputs only; never invent Egypt prices
  const [planPriceMinor, setPlan] = useState("0");
  const [interval, setInterval] = useState<"MONTHLY" | "ANNUAL">("MONTHLY");
  const [includedSeats, setIncluded] = useState("0");
  const [seatCount, setSeats] = useState("0");
  const [extraSeatPriceMinor, setExtraSeat] = useState("0");
  const [addonPriceMinor, setAddon] = useState("0");
  const [trialDays, setTrial] = useState("0");
  const [tenantCount, setTenants] = useState("1");
  const [currentMrrMinor, setCur] = useState("0");
  // Marketplace
  const [bookingsPerMonth, setBookings] = useState("0");
  const [ordersPerMonth, setOrders] = useState("0");
  const [averageTicketMinor, setAtv] = useState("0");
  const [feeType, setFeeType] = useState<"PERCENT" | "FLAT">("PERCENT");
  const [percentBps, setBps] = useState("0");
  const [flatMinor, setFlat] = useState("0");
  const [minMinor, setMin] = useState("");
  const [maxMinor, setMax] = useState("");
  const [cancellationRateBps, setCancel] = useState("0");
  const [refundRateBps, setRefund] = useState("0");
  const [result, setResult] = useState<Sim | null>(null);

  const run = useMutation({
    mutationFn: () =>
      rawApi<Sim>("POST", "/admin/internal/control-center/commercial-simulate", {
        currency,
        saas: {
          currency,
          planPriceMinor: Number(planPriceMinor),
          interval,
          includedSeats: Number(includedSeats),
          seatCount: Number(seatCount),
          extraSeatPriceMinor: Number(extraSeatPriceMinor),
          addonPriceMinor: Number(addonPriceMinor),
          trialDays: Number(trialDays),
          tenantCount: Number(tenantCount),
          currentMrrMinor: Number(currentMrrMinor),
        },
        marketplace: {
          currency,
          bookingsPerMonth: Number(bookingsPerMonth),
          ordersPerMonth: Number(ordersPerMonth),
          averageTicketMinor: Number(averageTicketMinor),
          feeType,
          percentBps: Number(percentBps),
          flatMinor: Number(flatMinor),
          minMinor: minMinor === "" ? null : Number(minMinor),
          maxMinor: maxMinor === "" ? null : Number(maxMinor),
          cancellationRateBps: Number(cancellationRateBps),
          refundRateBps: Number(refundRateBps),
        },
      }),
    onSuccess: setResult,
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate();
  };

  const field = (value: string, onChange: (v: string) => void, placeholder: string, testId?: string) => (
    <input aria-label={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      data-testid={testId}
      className="min-h-11 rounded-lg border bg-background px-3 text-sm"
    />
  );

  return (
    <div className="space-y-4" data-testid="cc-commercial-page">
      <PageHeader title={t("controlCenter.commercial.title")} hint={t("controlCenter.commercial.hint")} />
      <p className="text-sm text-muted-foreground" data-testid="cc-commercial-idle">
        {t("controlCenter.commercial.idle")}
      </p>
      <form className="grid max-w-2xl gap-3" onSubmit={onSubmit}>
        {field(currency, setCurrency, t("controlCenter.commercial.currency"), "cc-commercial-currency")}

        <p className="text-sm font-medium pt-1">{t("controlCenter.commercial.saasSection")}</p>
        {field(planPriceMinor, setPlan, t("controlCenter.commercial.planPrice"), "cc-commercial-plan")}
        <select aria-label={t("controlCenter.commercial.fieldInterval")}
          value={interval}
          onChange={(e) => setInterval(e.target.value as "MONTHLY" | "ANNUAL")}
          className="min-h-11 rounded-lg border bg-background px-3 text-sm"
          data-testid="cc-commercial-interval"
        >
          <option value="MONTHLY">{t("controlCenter.commercial.intervalMonthly")}</option>
          <option value="ANNUAL">{t("controlCenter.commercial.intervalAnnual")}</option>
        </select>
        {field(includedSeats, setIncluded, t("controlCenter.commercial.includedSeats"))}
        {field(seatCount, setSeats, t("controlCenter.commercial.seatCount"))}
        {field(extraSeatPriceMinor, setExtraSeat, t("controlCenter.commercial.extraSeatPrice"))}
        {field(addonPriceMinor, setAddon, t("controlCenter.commercial.addonPrice"))}
        {field(trialDays, setTrial, t("controlCenter.commercial.trialDays"))}
        {field(tenantCount, setTenants, t("controlCenter.commercial.tenantCount"))}
        {field(currentMrrMinor, setCur, t("controlCenter.commercial.currentMrr"))}

        <p className="text-sm font-medium pt-1">{t("controlCenter.commercial.marketplaceSection")}</p>
        {field(bookingsPerMonth, setBookings, t("controlCenter.commercial.bookings"), "cc-commercial-bookings")}
        {field(ordersPerMonth, setOrders, t("controlCenter.commercial.orders"))}
        {field(averageTicketMinor, setAtv, t("controlCenter.commercial.atv"), "cc-commercial-atv")}
        <select aria-label={t("controlCenter.commercial.fieldFeeType")}
          value={feeType}
          onChange={(e) => setFeeType(e.target.value as "PERCENT" | "FLAT")}
          className="min-h-11 rounded-lg border bg-background px-3 text-sm"
        >
          <option value="PERCENT">{t("controlCenter.commercial.feePercent")}</option>
          <option value="FLAT">{t("controlCenter.commercial.feeFlat")}</option>
        </select>
        {feeType === "PERCENT"
          ? field(percentBps, setBps, t("controlCenter.commercial.bps"))
          : field(flatMinor, setFlat, t("controlCenter.commercial.flatMinor"))}
        {field(minMinor, setMin, t("controlCenter.commercial.minMinor"))}
        {field(maxMinor, setMax, t("controlCenter.commercial.maxMinor"))}
        {field(cancellationRateBps, setCancel, t("controlCenter.commercial.cancellationBps"))}
        {field(refundRateBps, setRefund, t("controlCenter.commercial.refundBps"))}

        <Button type="submit" disabled={run.isPending} data-testid="cc-commercial-run">
          {run.isPending ? t("controlCenter.commercial.running") : t("controlCenter.commercial.run")}
        </Button>
      </form>
      {run.isError ? (
        <p className="text-sm text-destructive" role="alert" data-testid="cc-commercial-error">
          {t("controlCenter.commercial.loadFailed")}
        </p>
      ) : null}
      {!result && !run.isPending && !run.isError ? (
        <p className="text-sm text-muted-foreground" data-testid="cc-commercial-empty">
          {t("controlCenter.commercial.empty")}
        </p>
      ) : null}
      {result ? (
        <div className="rounded-xl border p-4 text-sm space-y-2" data-testid="cc-commercial-result">
          <p className="font-semibold" data-testid="cc-commercial-mode">
            {result.mode} · {result.currency}
          </p>
          <p>
            {t("controlCenter.commercial.resultSaasMrr")}: {result.saas?.recognizedMrrMinor ?? "—"}
          </p>
          <p>
            {t("controlCenter.commercial.resultDeltaMrr")}: {result.deltaMrrMinor}
          </p>
          <p>
            {t("controlCenter.commercial.resultMxGmv")}: {result.marketplace?.completedGmvMinor ?? "—"}
          </p>
          <p>
            {t("controlCenter.commercial.resultMxCommission")}: {result.estimatedCommissionMinor}
          </p>
          <p>
            {t("controlCenter.commercial.resultPlatformTake")}: {result.ecosystem?.combinedPlatformTakeMinor ?? "—"}
          </p>
          <ul className="mt-2 list-disc ps-5 text-muted-foreground">
            {result.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          {result.assumptions?.length ? (
            <div className="mt-2">
              <p className="font-medium">{t("controlCenter.commercial.assumptions")}</p>
              <ul className="list-disc ps-5 text-muted-foreground">
                {result.assumptions.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
