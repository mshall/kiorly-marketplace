import { createHash } from 'node:crypto';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Injectable } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { FALLBACK_CONSENT_DEFAULTS } from '@kiorly/platform/patient/patient-public';
import { SHARE_MAX_DAYS } from '../continuity/continuity-public';
import { TRUST_LINKS, TRUST_REVIEWERS, TRUST_SECTIONS, type L4, type Verifier } from './trust-center.content';

export const TRUST_LANGS = ['ar', 'en', 'fr', 'es'] as const;
export type TrustLang = (typeof TRUST_LANGS)[number];
/** Languages a native reviewer has signed for this document. Empty of fr and es until then (they are served as English with a notice). Arabic and English are also unsigned until the named reviewers sign. */
export const TRUST_REVIEWED_LANGS: readonly TrustLang[] = ['ar', 'en'];
export type StatementState = 'VERIFIED' | 'NOT_ACTIVE' | 'IN_REVIEW' | 'UNVERIFIED';

const NOTE: Record<'NOT_ACTIVE' | 'IN_REVIEW' | 'UNVERIFIED', L4> = {
  NOT_ACTIVE: { en: 'Not available yet.', ar: 'مش متاح لسه.', fr: 'Pas encore disponible.', es: 'Aún no disponible.' },
  IN_REVIEW: { en: 'This is being reviewed and is not published yet.', ar: 'ده تحت المراجعة ولسه ما اتنشرش.', fr: 'En cours de révision, pas encore publié.', es: 'En revisión; aún no está publicado.' },
  UNVERIFIED: { en: 'We cannot confirm this right now, so we are not stating it.', ar: 'مش قادرين نأكد ده دلوقتي، فمش بنقوله.', fr: 'Nous ne pouvons pas le confirmer pour le moment, nous ne l\'affirmons donc pas.', es: 'No podemos confirmarlo ahora, por lo que no lo afirmamos.' },
};

export interface PolicyFacts { maxDays: number; withdrawSeconds: number; quietStart: string; quietEnd: string }
export const trustFacts = (): PolicyFacts => ({ maxDays: SHARE_MAX_DAYS, withdrawSeconds: FALLBACK_CONSENT_DEFAULTS.withdrawalPropagationSeconds, quietStart: FALLBACK_CONSENT_DEFAULTS.quietHoursStart, quietEnd: FALLBACK_CONSENT_DEFAULTS.quietHoursEnd });
export const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? `{${k}}`));
export const hostingRegion = (env: NodeJS.ProcessEnv = process.env): string | null => (env.KIORLY_DATA_REGION || env.AWS_REGION || '').trim() || null;

/** V7-I section 13: the Trust Center. Statements are verified against the running deployment on every request, never against a document. */
@Injectable()
export class TrustCenterService {
  constructor(private readonly modules: ModulesContainer, private readonly flags: FlagsService) {}

  /** "METHOD path" of every route a controller of THIS process registered (no global prefix). */
  routeIndex(): Set<string> {
    const out = new Set<string>();
    const join = (...p: string[]) => p.map((x) => String(x ?? '').replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
    const RM = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];
    for (const mod of this.modules.values()) for (const w of mod.controllers.values()) {
      const inst = w.metatype as undefined | (new (...a: never[]) => unknown);
      if (!inst) continue;
      const base = Reflect.getMetadata(PATH_METADATA, inst);
      if (base === undefined) continue;
      for (const name of Object.getOwnPropertyNames(inst.prototype)) {
        const h = (inst.prototype as Record<string, unknown>)[name];
        if (typeof h !== 'function') continue;
        const m = Reflect.getMetadata(METHOD_METADATA, h); const sub = Reflect.getMetadata(PATH_METADATA, h);
        if (m === undefined) continue;
        const paths = Array.isArray(base) ? base : [base];
        for (const b of paths) out.add(`${RM[m] ?? 'GET'} ${join(b, Array.isArray(sub) ? sub[0] : sub)}`);
      }
    }
    return out;
  }

  private async verify(v: Verifier, routes: Set<string>, region: string | null): Promise<{ state: StatementState; owner?: string; ref?: string }> {
    if (v.kind === 'review') return { state: 'IN_REVIEW', owner: v.owner, ref: v.ref };
    if (v.kind === 'hosting') return { state: region ? 'VERIFIED' : 'UNVERIFIED' };
    if (!routes.has(`${v.method} ${v.path}`)) return { state: 'UNVERIFIED' };
    if (v.flag && !(await this.flags.isEnabled(v.flag).catch(() => false))) return { state: 'NOT_ACTIVE' };
    return { state: 'VERIFIED' };
  }

  async build(requested: string) {
    const lang: TrustLang = (TRUST_LANGS as readonly string[]).includes(requested) ? (requested as TrustLang) : 'en';
    const degraded = !TRUST_REVIEWED_LANGS.includes(lang);
    const rendered: TrustLang = degraded ? 'en' : lang;
    const routes = this.routeIndex(); const region = hostingRegion();
    const facts = { ...trustFacts(), region: region ?? '' };
    const rank: StatementState[] = ['UNVERIFIED', 'IN_REVIEW', 'NOT_ACTIVE', 'VERIFIED'];
    const sections = await Promise.all(TRUST_SECTIONS.map(async (s) => ({
      id: s.id, title: s.title[rendered],
      statements: await Promise.all(s.statements.map(async (st) => {
        const rs = await Promise.all(st.verify.map((v) => this.verify(v, routes, region)));
        const worst = rs.reduce((a, r) => (rank.indexOf(r.state) < rank.indexOf(a.state) ? r : a), rs[0]);
        const state = worst.state;
        return { id: st.id, state, text: state === 'VERIFIED' ? fill(st.text[rendered], facts) : NOTE[state][rendered],
          ...(state === 'IN_REVIEW' ? { reviewer: { role: TRUST_REVIEWERS[worst.owner as keyof typeof TRUST_REVIEWERS]?.role ?? null, name: TRUST_REVIEWERS[worst.owner as keyof typeof TRUST_REVIEWERS]?.name ?? null, tracked: worst.ref } } : {}) };
      })),
      links: await Promise.all(s.links.map(async (id) => { const l = TRUST_LINKS[id]; const r = await this.verify({ kind: 'route', ...l.api }, routes, region); return { id, label: l.label[rendered], appRoute: l.appRoute, available: r.state === 'VERIFIED' }; })),
    })));
    const contentHash = createHash('sha256').update(JSON.stringify({ TRUST_SECTIONS, TRUST_LINKS })).digest('hex').slice(0, 10);
    return {
      language: { requested: lang, rendered, degraded, ...(degraded ? { notice: 'This language is not reviewed yet; the English text is shown.' } : {}) },
      policy: { revision: `2026-12-19.${contentHash}`, publishedAt: null as string | null, approvals: [] as Array<{ by: string; at: string }>, reviewStatus: 'PENDING_NAMED_REVIEW', reviewers: Object.values(TRUST_REVIEWERS) },
      contact: { supportRequestRoute: 'support/guest-tickets', supportPolicyRoute: 'support/policy', email: process.env.TRUST_CONTACT_EMAIL?.trim() || null },
      sections,
    };
  }
}
