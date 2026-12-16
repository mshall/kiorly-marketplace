import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { KeyRound, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/Logo";
import { LoadingState, UnavailableState } from "@/components/states";
import { FeatureGate, useFeature } from "@/hooks/useFeature";
import { useAuth } from "@/auth/AuthProvider";
import ActivationRedeem from "@/components/ActivationRedeem";
import { ApiError } from "@/api/errors";
import { activationErrorKey, useActivationLanding } from "@/api/patientAcquisition";

const FLAG = "kiorly.patient_acquisition_activation";

/**
 * `/activate/:token` — ADR-110 patient marketplace activation landing (PHI-free).
 * Gated by launch-locked `kiorly.patient_acquisition_activation` (OFF until counsel + pilot).
 * Never auto-creates accounts; CTAs only open Passport sign-in / join with return path.
 */
export default function ActivationLandingPage() {
  return (
    <FeatureGate flag={FLAG} fallback={<UnavailableState featureKey={FLAG} awaiting />}>
      <ActivationBody />
    </FeatureGate>
  );
}

function ActivationBody() {
  const { token = "" } = useParams();
  const { t } = useTranslation();
  const { status, login } = useAuth();
  const { awaiting, isLoading: flagLoading } = useFeature(FLAG);
  const q = useActivationLanding(token);

  if (flagLoading || status === "loading" || q.isLoading) {
    return (
      <div className="container flex max-w-lg flex-col items-center gap-6 py-12" data-testid="activation-landing">
        <LoadingState label={t("acquisition.checking")} />
      </div>
    );
  }

  if (awaiting) {
    return (
      <div className="container max-w-lg py-12" data-testid="activation-landing">
        <UnavailableState featureKey={FLAG} awaiting />
      </div>
    );
  }

  const errCode = q.error instanceof ApiError ? activationErrorKey(q.error.code) : q.error ? "generic" : null;
  const bad = !token || errCode === "invalid" || errCode === "generic";
  const expired = errCode === "expired";
  const off = errCode === "off";
  const ready = q.data?.status === "READY";
  const provider = q.data?.providerDisplayName ?? "";
  const branch = q.data?.branchLabel;

  return (
    <div className="container flex max-w-lg flex-col items-center gap-6 py-12 text-center" data-testid="activation-landing">
      <meta name="robots" content="noindex" />
      <Logo height={72} />
      <div className="kx-card w-full space-y-4 p-6 sm:p-8">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-accent text-primary" aria-hidden="true">
          <KeyRound className="h-7 w-7" />
        </span>
        {off ? (
          <>
            <h1 className="text-2xl" data-testid="activation-off">{t("acquisition.offTitle")}</h1>
            <p className="text-muted-foreground">{t("acquisition.offBody")}</p>
            <Button asChild><Link to="/">{t("acquisition.browse")}</Link></Button>
          </>
        ) : expired ? (
          <>
            <h1 className="text-2xl" data-testid="activation-expired">{t("acquisition.expiredTitle")}</h1>
            <p className="text-muted-foreground">{t("acquisition.expiredBody")}</p>
            <Button asChild><Link to="/">{t("acquisition.browse")}</Link></Button>
          </>
        ) : bad || !ready ? (
          <>
            <h1 className="text-2xl" data-testid="activation-invalid">{t("acquisition.invalidTitle")}</h1>
            <p className="text-muted-foreground">{t("acquisition.invalidBody")}</p>
            {q.error && (
              <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
                <TriangleAlert className="h-4 w-4" aria-hidden="true" />
                {t("acquisition.invalidBody")}
              </p>
            )}
            <Button asChild><Link to="/">{t("acquisition.browse")}</Link></Button>
          </>
        ) : (
          <>
            <h1 className="text-2xl" data-testid="activation-title">{t("acquisition.title")}</h1>
            <p className="text-muted-foreground">
              {branch
                ? t("acquisition.bodyBranch", { provider, branch })
                : t("acquisition.body", { provider })}
            </p>
            {status === "signedIn" ? (
              <ActivationRedeem token={token} />
            ) : (
              <>
            <Button
                size="lg"
                className="w-full"
                onClick={() => void login(`/activate/${encodeURIComponent(token)}`, { intent: "register" })}
                data-testid="activation-signup"
              >
                {t("acquisition.signup")}
              </Button>
              <Button
                size="lg"
                variant="outline"
                className="w-full"
                onClick={() => void login(`/activate/${encodeURIComponent(token)}`)}
                data-testid="activation-signin"
              >
                {t("acquisition.signin")}
              </Button>
              <p className="text-xs text-muted-foreground">{t("acquisition.consentHint")}</p>
              </>
            )}
            <p className="text-xs text-muted-foreground">{t("acquisition.privacy")}</p>
          </>
        )}
      </div>
    </div>
  );
}
