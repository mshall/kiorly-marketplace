import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rawApi } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/states";

type DamList = {
  items?: Array<{
    id: string;
    filename: string;
    product: string;
    market: string;
    folder: string;
    mimeType: string;
    byteSize: number;
    status: string;
    tags: string[];
    altText?: { en?: string | null; ar?: string | null };
    title?: string | null;
    ownerSub?: string;
    currentVersion?: number;
  }>;
  total?: number;
};

function productForMode(mode: "governance" | "marketplace" | "business"): string {
  if (mode === "marketplace") return "marketplace";
  if (mode === "business") return "business";
  return "shared";
}

/** R10-09 DAM browse/upload panel — authenticated only; no CDN URL minting. */
export function CmsDamPanel({ mode }: { mode: "governance" | "marketplace" | "business" }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const product = productForMode(mode);
  const [folder, setFolder] = useState("/");
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [altEn, setAltEn] = useState("");
  const [altAr, setAltAr] = useState("");

  const list = useQuery({
    queryKey: ["cc-cms-dam", product, folder, q, tag],
    queryFn: async () => {
      const params = new URLSearchParams({ product, limit: "50" });
      if (folder && folder !== "/") params.set("folder", folder);
      if (q) params.set("q", q);
      if (tag) params.set("tag", tag);
      return rawApi<DamList>("GET", `/admin/internal/control-center/cms/dam/assets?${params}`);
    },
    retry: false,
  });

  const fail = (e: unknown) => {
    const err = e as { code?: string; message?: string };
    setError(err.code ? `${err.code}: ${err.message ?? ""}` : String(err.message ?? e));
  };

  const uploadMut = useMutation({
    mutationFn: async (file: File) => {
      setError(null);
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
      const contentBase64 = btoa(binary);
      return rawApi("POST", "/admin/internal/control-center/cms/dam/assets", {
        product,
        market: "EG",
        folder,
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        contentBase64,
        altTextEn: altEn || undefined,
        altTextAr: altAr || undefined,
        tags: tag ? [tag] : [],
      });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cc-cms-dam"] }),
    onError: fail,
  });

  const archiveMut = useMutation({
    mutationFn: (id: string) => rawApi("POST", `/admin/internal/control-center/cms/dam/assets/${id}/archive`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cc-cms-dam"] }),
    onError: fail,
  });

  const items = list.data?.items ?? [];

  return (
    <section className="rounded-xl border p-4 space-y-3" data-testid="cc-cms-dam">
      <div>
        <h2 className="font-semibold">{t("controlCenter.content.damTitle")}</h2>
        <p className="text-sm text-muted-foreground">{t("controlCenter.content.damHint")}</p>
      </div>

      {error ? (
        <p className="text-sm text-destructive" role="alert" data-testid="cc-cms-dam-error">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2 items-end">
        <label className="text-xs">
          {t("controlCenter.content.damFolder")}
          <Input className="mt-1 w-40" dir="ltr" value={folder} onChange={(e) => setFolder(e.target.value || "/")} data-testid="cc-cms-dam-folder" />
        </label>
        <label className="text-xs">
          {t("controlCenter.content.damSearch")}
          <Input className="mt-1 w-40" value={q} onChange={(e) => setQ(e.target.value)} data-testid="cc-cms-dam-search" />
        </label>
        <label className="text-xs">
          {t("controlCenter.content.damTag")}
          <Input className="mt-1 w-32" dir="ltr" value={tag} onChange={(e) => setTag(e.target.value)} data-testid="cc-cms-dam-tag" />
        </label>
        <label className="text-xs">
          alt EN
          <Input className="mt-1 w-36" value={altEn} onChange={(e) => setAltEn(e.target.value)} />
        </label>
        <label className="text-xs">
          alt AR
          <Input className="mt-1 w-36" dir="rtl" value={altAr} onChange={(e) => setAltAr(e.target.value)} />
        </label>
        <label className="text-xs">
          {t("controlCenter.content.damUpload")}
          <Input
            className="mt-1 w-56"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
            disabled={uploadMut.isPending}
            data-testid="cc-cms-dam-file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadMut.mutate(f);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {list.isLoading ? <LoadingState label={t("controlCenter.content.damLoading")} /> : null}

      <ul className="divide-y rounded-md border" data-testid="cc-cms-dam-list">
        {items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm" data-testid={`cc-cms-dam-item-${a.id}`}>
            <div>
              <p className="font-medium">{a.title || a.filename}</p>
              <p className="text-xs text-muted-foreground font-mono">
                {a.id} · {a.mimeType} · {a.byteSize}B · {a.folder} · v{a.currentVersion ?? 1} · {a.status}
              </p>
              {a.tags?.length ? <p className="text-xs text-muted-foreground">tags: {a.tags.join(", ")}</p> : null}
            </div>
            <Button size="sm" variant="outline" disabled={a.status === "ARCHIVED" || archiveMut.isPending} onClick={() => archiveMut.mutate(a.id)}>
              {t("controlCenter.content.damArchive")}
            </Button>
          </li>
        ))}
        {!list.isLoading && items.length === 0 ? (
          <li className="p-3 text-sm text-muted-foreground">{t("controlCenter.content.damEmpty")}</li>
        ) : null}
      </ul>
      <p className="text-xs text-muted-foreground" data-testid="cc-cms-dam-residual">
        {t("controlCenter.content.damResidual")}
      </p>
    </section>
  );
}
