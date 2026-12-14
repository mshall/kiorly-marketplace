import { useTranslation } from "react-i18next";
import { InviteQr } from "@/components/referral/InviteQr";
import { isPublicShareLink } from "@/lib/provider-links";

/** QR of a provider's public booking link, for a poster or a card. Draws nothing for a link that is not a plain public profile address. */
export function ProviderShareQr({ link, size = 192 }: { link: string; size?: number }) {
  const { t } = useTranslation();
  if (!isPublicShareLink(link)) return null;
  return (
    <figure className="inline-flex flex-col items-center gap-2" data-testid="provider-share-qr">
      <InviteQr value={link} size={size} />
      <figcaption className="max-w-[24ch] break-words text-center text-xs text-muted-foreground">{t("providerShare.caption", { defaultValue: "Scan to see open times and book" })}</figcaption>
    </figure>
  );
}
