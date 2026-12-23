/** One language's catalogue files, by the namespace file they come from. */
export interface Parts {
  main: Record<string, unknown>;
  sr: unknown; referral: unknown; sponsored: unknown; continuity: unknown; care: unknown; corporate: unknown; loyalty: unknown; dx: unknown; rxc: unknown; rxw: unknown;
  passport: unknown; lp: unknown; fb: unknown; apply: unknown; rel: unknown; careHub: unknown; pro: unknown;
  idn: Record<string, unknown>;
  mt: Record<string, unknown>;
  ra: unknown;
  ob: { entry: unknown; welcome: unknown; home: Record<string, unknown> };
  lang: unknown;
  sd: unknown;
  mw: unknown;
  swl: unknown;
  psr: unknown;
}

/**
 * Builds the single i18next `translation` tree of one language from its files. The runtime prefixes (`sr`, `referral`, `dx`, `rxc`, `mt`, `idn`, `ra`...)
 * are the contract between the catalogue files and the components; critical.ts lists which of them are T3. Same assembly for ar, en, fr and es.
 */
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function assemble(p: Parts): Record<string, unknown> {
  return {
    ...p.main,
    sr: p.sr, referral: p.referral, sponsored: p.sponsored, continuity: p.continuity, care: p.care, corporate: p.corporate, loyalty: p.loyalty, dx: p.dx, rxc: p.rxc, rxw: p.rxw,
    passport: p.passport, lp: p.lp, fb: p.fb, apply: p.apply, rel: p.rel, careHub: p.careHub, pro: p.pro, idn: p.idn,
    mt: { ...p.mt, error: { ...obj(p.mt.error), ...obj(p.idn.errors) } },
    ra: p.ra,
    lang: p.lang,
    sd: p.sd,
    mw: p.mw,
    swl: p.swl,
    psr: p.psr,
    entry: p.ob.entry, welcome: p.ob.welcome, home: { ...obj(p.main.home), ...obj(p.ob.home) },
  };
}
