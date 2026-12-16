/**
 * KIORLY_I18N_FR_ES (W2-MP-OPS). Tier T3 (clinical, consent, financial, legal) copy is never served in French or Spanish until it is
 * NATIVE_CRITICAL_APPROVED: the user sees the approved English source instead, with a localised notice. This file mirrors
 * `_docs/i18n-fr-es/critical-keys.json` (ops-console surface) and `platform/i18n/critical.ts` of the programme workspace.
 * The list errs on the side of more copy kept in the source language: removing a key from it needs the domain owner.
 * Native sign-off owners (none engaged yet): finance for payment and price, counsel for consent and legal, clinical lead for clinical.
 */

export type ContentDomain = "clinical" | "consent" | "financial" | "legal";
export interface CriticalVerdict { critical: boolean; via?: "namespace" | "token"; domain?: ContentDomain; detail?: string }

/** Top-level namespaces of the ops console that are wholly T3 (`namespacesBySurface["ops-console"]`). */
export const OPS_CRITICAL_NAMESPACES = ["pay", "commissions", "revenueAssurance", "kiorlyPrices", "internalRoles", "identityGovernance"] as const;

export const UNIVERSAL_TOKEN_CLASSES: Readonly<Record<string, { domain: ContentDomain; tokens: readonly string[] }>> = {
  consent: { domain: "consent", tokens: ["consent", "guardian", "majority", "privacy", "terms", "gdpr", "erasure", "deletion", "withdraw"] },
  financial: { domain: "financial", tokens: ["price", "pricing", "invoice", "refund", "billing", "payment", "pay", "receipt", "deposit", "fee", "charge", "balance", "statement", "settlement", "commission", "tax", "vat", "credit", "topup", "subscription", "quote", "amountdue"] },
  clinical: { domain: "clinical", tokens: ["diagnosis", "prescription", "rx", "erx", "dose", "dosage", "allergy", "emergency", "discharge", "finding", "findings", "laterality", "medication", "dispense", "specimen", "referral", "abnormal", "vitals", "result", "results", "critical"] },
  legal: { domain: "legal", tokens: ["legal", "liability", "disclaimer", "licence", "license", "compliance"] },
};

const flat = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Lowercase word tokens of a catalogue key: split on dots, dashes, underscores and camelCase boundaries. */
export function keyTokens(key: string): string[] {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

const classify = (tokens: Set<string>): { domain: ContentDomain; detail: string } | null => {
  const stems = new Set([...tokens, ...[...tokens].map((t) => t.replace(/s$/, ""))]);
  for (const [cls, v] of Object.entries(UNIVERSAL_TOKEN_CLASSES)) { const hit = v.tokens.find((t) => stems.has(t)); if (hit) return { domain: v.domain, detail: `${cls}:${hit}` }; }
  return null;
};

/** `key` is the dotted path inside the merged catalogue, array indexes included (`pay.control.rows.0.label`). */
export function isCriticalKey(key: string): CriticalVerdict {
  const first = flat(key.split(".")[0] ?? "");
  const ns = OPS_CRITICAL_NAMESPACES.find((n) => flat(n) === first);
  if (ns) return { critical: true, via: "namespace", domain: classify(new Set(keyTokens(ns)))?.domain ?? "financial", detail: ns };
  const hit = classify(new Set(keyTokens(key)));
  if (hit) return { critical: true, via: "token", ...hit };
  return { critical: false };
}

type Tree = { [k: string]: unknown };
const isTree = (v: unknown): v is Tree => !!v && typeof v === "object" && !Array.isArray(v);

/** Dotted paths of every critical string leaf in a catalogue tree. */
export function criticalPaths(tree: Tree, prefix = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(tree)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (isTree(v)) out.push(...criticalPaths(v, p));
    else if (Array.isArray(v)) v.forEach((x, i) => { if (isTree(x)) out.push(...criticalPaths(x, `${p}.${i}`)); else if (typeof x === "string" && isCriticalKey(`${p}.${i}`).critical) out.push(`${p}.${i}`); });
    else if (typeof v === "string" && isCriticalKey(p).critical) out.push(p);
  }
  return out;
}

/** A copy of a French or Spanish catalogue without its T3 strings: i18next then falls back to the approved English source. Arrays keep their length so indexes stay aligned. */
export function stripCritical(tree: Tree, prefix = ""): Tree {
  const out: Tree = {};
  for (const [k, v] of Object.entries(tree)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (isTree(v)) { const sub = stripCritical(v, p); if (Object.keys(sub).length) out[k] = sub; }
    else if (Array.isArray(v)) {
      const arr = v.map((x, i) => (isTree(x) ? stripCritical(x, `${p}.${i}`) : typeof x === "string" && isCriticalKey(`${p}.${i}`).critical ? null : x));
      if (arr.some((x) => x !== null && !(isTree(x) && Object.keys(x).length === 0))) out[k] = arr;
    } else if (!(typeof v === "string" && isCriticalKey(p).critical)) out[k] = v;
  }
  return out;
}
