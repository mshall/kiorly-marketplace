import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** One gate as the API serves it from the gate registry (single source: gate-catalogue.ts). */
export interface GateRecord {
  gateId: string;
  nameEn: string; nameAr: string; descriptionEn: string; descriptionAr: string; whyEn: string; whyAr: string;
  approver: string; requirementEn: string; requirementAr: string;
  flags?: { key: string }[];
}

export const gateText = (g: GateRecord, lang: string) => {
  const ar = lang.startsWith("ar");
  return { name: (ar ? g.nameAr : g.nameEn) || g.gateId, description: ar ? g.descriptionAr : g.descriptionEn, why: ar ? g.whyAr : g.whyEn, requirement: ar ? g.requirementAr : g.requirementEn };
};

/** Info button + popup for a gate: id, name, what it is, why it exists, what it unlocks, who approves and with which step-up. Keyboard and screen-reader friendly; logical (RTL-safe) spacing. */
export function GateInfoButton({ gate }: { gate: GateRecord }) {
  const { t, i18n } = useTranslation(); const [open, setOpen] = useState(false);
  const x = gateText(gate, i18n.language);
  return (
    <>
      <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={t("flags.gateInfo.open", { id: gate.gateId, name: x.name })} data-testid={`gate-info-${gate.gateId}`}>
        <Info aria-hidden="true" className="size-4" />
      </Button>
      {open && (
        <Dialog open onOpenChange={(o) => !o && setOpen(false)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="gate-info-dialog">
            <DialogHeader>
              <DialogTitle>{x.name}</DialogTitle>
              <DialogDescription>{t("flags.gateInfo.idLabel")}: <code dir="ltr" data-testid="gate-info-id">{gate.gateId}</code></DialogDescription>
            </DialogHeader>
            <dl className="space-y-3 text-sm text-start">
              <div><dt className="font-semibold">{t("flags.gateInfo.what")}</dt><dd data-testid="gate-info-what">{x.description}</dd></div>
              <div><dt className="font-semibold">{t("flags.gateInfo.why")}</dt><dd data-testid="gate-info-why">{x.why}</dd></div>
              <div><dt className="font-semibold">{t("flags.gateInfo.unlocks")}</dt><dd data-testid="gate-info-unlocks">{gate.flags?.length ? <ul className="mt-1 space-y-0.5">{gate.flags.map((f) => <li key={f.key}><code dir="ltr">{f.key}</code></li>)}</ul> : t("flags.gateInfo.noFlags")}<p className="mt-1 text-xs text-muted-foreground">{t("flags.gateInfo.unlocksNote")}</p></dd></div>
              <div><dt className="font-semibold">{t("flags.gateInfo.approver")}</dt><dd data-testid="gate-info-approver">{t(`flags.gateInfo.approvers.${gate.approver}`, { defaultValue: gate.approver })}<br />{x.requirement}<br /><span className="text-xs text-muted-foreground">{t("flags.gateInfo.stepUp")}</span></dd></div>
            </dl>
            <div className="flex justify-end"><Button type="button" variant="outline" onClick={() => setOpen(false)} data-testid="gate-info-close">{t("common.close", { defaultValue: "Close" })}</Button></div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
