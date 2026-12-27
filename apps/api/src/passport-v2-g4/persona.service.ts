import { Injectable, Inject } from '@nestjs/common';
import { PROVIDER_OWNED_READS, type ProviderOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { randomUUID } from 'node:crypto';
import { OPS_ROLES, type AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, forbidden, unavailable } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';
import { audit } from './g4-audit';
import {
  actingBanner, decideSwitch, mayAccess, openDeepLink, partitionKey, signOutAll, signOutPersona, PERSONAS,
  type ActingSession, type DataRequest, type DeepLink, type Grants, type Persona, type TokenFacts,
} from './persona-core';

const SESSION_HOURS: Record<Persona, number> = { PERSONAL: 12, FAMILY_DELEGATE: 4, PROFESSIONAL: 8, BUSINESS_OWNER: 4, STAFF: 8, PRIVILEGED_ADMIN: 1 };
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,120}$/;

/** Token client id -> audience, from config. Unconfigured means every audience-bound persona refuses (fail closed); it is a TEST/ops configuration item, never a guess. */
export function audienceOf(clientId: string | undefined, raw = process.env.KX_PERSONA_CLIENT_AUDIENCES): string {
  if (!clientId || !raw) return 'unmapped';
  try { const m = JSON.parse(raw) as Record<string, string>; return typeof m[clientId] === 'string' ? m[clientId] : 'unmapped'; } catch { return 'unmapped'; }
}

/**
 * PASSPORT V2 s11. Reuses the one Global Identity: `sub`, acr/amr/auth_time and the client id of whichever IdP issued the token (Cognito today, Keycloak where deployed; both use the same
 * claims through the existing guard). The persona list is DERIVED here from existing records; nothing the client sends can add a persona.
 */
@Injectable()
export class PersonaService {
  constructor(private readonly prisma: PrismaService, @Inject(PROVIDER_OWNED_READS) private readonly providerOwned: ProviderOwnedReads, private readonly zoneReads: ZoneReads) {}

  private token(u: AuthUser): TokenFacts {
    return { sub: u.sub, audience: audienceOf(u.clientId), acr: u.acr, amr: u.amr, authTime: u.authTime, hasInternalRole: u.roles.some((r) => OPS_ROLES.includes(r)) };
  }

  /** Server-derived grants from the relationship registry and professional registry. */
  async grants(u: AuthUser, at = new Date()): Promise<Grants> {
    const [prac, rels] = await Promise.all([
      this.providerOwned.registryPractitioner.findFirst({ where: { accountSub: u.sub, status: 'VERIFIED' }, select: { id: true } }),
      this.zoneReads.of('IdentityRelationship').findMany({ where: { sourceKind: 'ACCOUNT', sourceId: u.sub, status: 'ACTIVE', validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gt: at } }] } }, { kind: 'ENTITY_SET', ids: [u.sub] }),
    ]);
    const pracRels = prac ? await this.zoneReads.of('IdentityRelationship').findMany({ where: { sourceKind: 'PRACTITIONER', sourceId: prac.id, status: 'ACTIVE', validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gt: at } }] } }, { kind: 'ENTITY_SET', ids: [prac.id] }) : [];
    const all = [...rels, ...pracRels];
    const scopeOf = (r: (typeof rels)[number]) => { const s = (r.restrictions as { familyScope?: unknown } | null)?.familyScope; return Array.isArray(s) ? s.filter((x): x is 'PAY' | 'SCHEDULE' | 'CLINICAL' => ['PAY', 'SCHEDULE', 'CLINICAL'].includes(String(x))) : null; };
    return {
      personal: true,
      professional: prac ? { practitionerId: prac.id } : null,
      businessOwner: all.filter((r) => r.type === 'OWNS' || r.type === 'REPRESENTS').map((r) => r.targetId),
      staff: all.filter((r) => ['MEMBER_OF', 'EMPLOYED_BY', 'WORKS_AT'].includes(r.type)).map((r) => ({ orgId: r.targetId, branchId: r.branchId })),
      // A family delegation is a DELEGATED_ACCESS row that carries an explicit familyScope. Organisation-admin delegations (no familyScope) never become a family persona.
      delegations: rels.filter((r) => r.type === 'DELEGATED_ACCESS' && scopeOf(r)).map((r) => ({ principalSub: r.targetId, scope: scopeOf(r)!, validTo: r.validTo })),
      admin: u.roles.some((x) => OPS_ROLES.includes(x)),
    };
  }

  /** The personas this signed-in account could act as right now (names only, no data). */
  async available(u: AuthUser) {
    const g = await this.grants(u);
    return { sub: u.sub, audience: audienceOf(u.clientId), personas: PERSONAS.filter((p) => ({ PERSONAL: g.personal, PROFESSIONAL: !!g.professional, BUSINESS_OWNER: g.businessOwner.length > 0, STAFF: g.staff.length > 0, FAMILY_DELEGATE: g.delegations.length > 0, PRIVILEGED_ADMIN: g.admin })[p]) };
  }

  /** Start acting in a persona in one browser tab. Replaces any earlier context of that tab. */
  async switch(u: AuthUser, b: { tabId: string; persona: Persona; subjectRef?: string; orgId?: string; branchId?: string }, now = new Date()) {
    if (!u.sid) throw badRequest('SESSION_REQUIRED', 'A signed-in session is required');
    if (!SAFE_ID.test(b.tabId ?? '') || !PERSONAS.includes(b.persona)) throw badRequest('INVALID_REQUEST', 'tabId and a known persona are required');
    const d = decideSwitch(this.token(u), await this.grants(u, now), b, now.getTime());
    if (!d.allow) {
      await audit(this.prisma, 'PERSONA', 'ACCOUNT', u.sub, 'SWITCH_DENIED', u.sub, { persona: b.persona, reason: d.reason });
      if (d.reason === 'STEP_UP_REQUIRED') throw Object.assign(forbidden('STEP_UP_REQUIRED', 'Fresh multi-factor sign-in is required for this context', { persona: b.persona }), { stepUp: true });
      throw forbidden(d.reason, 'This context is not available to this sign-in');
    }
    const c = d.context, partition = partitionKey(c);
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.pv2ActingSession.updateMany({ where: { sub: u.sub, sid: u.sid!, tabId: b.tabId, revokedAt: null }, data: { revokedAt: now } });
      const r = await tx.pv2ActingSession.create({ data: { sub: u.sub, sid: u.sid!, tabId: b.tabId, persona: c.persona, subjectRef: c.subjectRef, orgId: c.orgId ?? null, branchId: c.branchId ?? null, partition, stepUpAt: c.persona === 'PRIVILEGED_ADMIN' ? now : null, expiresAt: new Date(now.getTime() + SESSION_HOURS[c.persona] * 3_600_000) } });
      await audit(tx, 'PERSONA', 'ACCOUNT', u.sub, 'SWITCHED', u.sub, { persona: c.persona, subjectRef: c.subjectRef, tabId: b.tabId });
      return r;
    });
    return { id: row.id, persona: c.persona, destination: c.subjectRef, partition, expiresAt: row.expiresAt, banner: actingBanner(c, { person: u.name ?? u.sub, destination: c.subjectRef }) };
  }

  /** Re-read of the acting context by a tab. Revoked or expired contexts tell the client to clear that partition's cache and drafts. */
  async current(u: AuthUser, tabId: string, now = new Date()) {
    const s = await this.prisma.pv2ActingSession.findFirst({ where: { sub: u.sub, sid: u.sid ?? '', tabId }, orderBy: { createdAt: 'desc' } });
    if (!s) return { live: false, clearPartition: false, context: null };
    const live = !s.revokedAt && s.expiresAt > now;
    return { live, clearPartition: !live, context: live ? { persona: s.persona, destination: s.subjectRef, partition: s.partition, expiresAt: s.expiresAt } : null };
  }

  /** End one persona everywhere (every tab) for this account; other personas stay. */
  async signOutPersona(u: AuthUser, persona: Persona, now = new Date()) {
    const rows = await this.prisma.pv2ActingSession.findMany({ where: { sub: u.sub, revokedAt: null }, take: 500 });
    const r = signOutPersona(rows as unknown as ActingSession[], u.sub, persona, now);
    if (r.revoked.length) await this.prisma.pv2ActingSession.updateMany({ where: { id: { in: r.revoked } }, data: { revokedAt: now } });
    await audit(this.prisma, 'PERSONA', 'ACCOUNT', u.sub, 'PERSONA_SIGNED_OUT', u.sub, { persona, count: r.revoked.length });
    return { persona, revoked: r.revoked.length };
  }
  async signOutEverything(u: AuthUser, now = new Date()) {
    const rows = await this.prisma.pv2ActingSession.findMany({ where: { sub: u.sub, sid: u.sid ?? '', revokedAt: null }, take: 500 });
    const ids = signOutAll(rows as unknown as ActingSession[], u.sub, u.sid ?? '');
    if (ids.length) await this.prisma.pv2ActingSession.updateMany({ where: { id: { in: ids } }, data: { revokedAt: now } });
    await audit(this.prisma, 'PERSONA', 'ACCOUNT', u.sub, 'ALL_CONTEXTS_SIGNED_OUT', u.sub, { count: ids.length });
    return { revoked: ids.length };
  }

  /**
   * Server verdict for patient-owned data. Clinical record consent lives in Passport and the products, not in this marketplace: `consentedScope` is therefore always false here, so a clinical-record
   * request from a professional, staff or owner context is always denied by this service (SCHEDULE requests may pass on a confirmed booking). The products call their own consent engines.
   * The care relationship is looked up here from the tab's acting context, never taken from the client.
   */
  async mayAccess(u: AuthUser, tabId: string, req: Pick<DataRequest, 'kind' | 'subjectSub'>, now = new Date()) {
    const s = await this.prisma.pv2ActingSession.findFirst({ where: { sub: u.sub, sid: u.sid ?? '', tabId, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' } });
    if (!s) throw forbidden('NO_ACTING_CONTEXT', 'Choose who you are acting as first');
    const g = await this.grants(u, now);
    const care = ['PROFESSIONAL', 'STAFF', 'BUSINESS_OWNER'].includes(s.persona) ? await this.careRelationship(s.persona === 'PROFESSIONAL' ? (g.professional?.practitionerId ?? '') : (s.orgId ?? s.subjectRef), req.subjectSub) : false;
    const v = mayAccess({ sub: u.sub, persona: s.persona as Persona, subjectRef: s.subjectRef, orgId: s.orgId, branchId: s.branchId }, g, { ...req, activeCareRelationship: care, consentedScope: false }, now.getTime());
    await audit(this.prisma, 'PERSONA', 'ACCOUNT', u.sub, v.allow ? 'ACCESS_ALLOWED' : 'ACCESS_DENIED', u.sub, { kind: req.kind, persona: s.persona, reason: v.reason });
    return v;
  }
  /** Care relationship: a live patient-led connection to this provider organisation (ps-05) whose grant covers records. Employment is never consulted. */
  private async careRelationship(providerRef: string, patientSub: string): Promise<boolean> {
    if (!providerRef) return false;
    try {
      const n = await this.prisma.passportReservation.count({ where: { orgId: providerRef, patientSub, status: { in: ['CONFIRMED', 'COMPLETED'] } } });
      return n > 0;
    } catch { throw unavailable('CARE_RELATIONSHIP_UNAVAILABLE', 'Care relationship could not be checked'); }
  }

  deepLink(link: DeepLink, current: { persona: Persona; subjectRef: string } | null) {
    return openDeepLink(link, current ? { sub: '', persona: current.persona, subjectRef: current.subjectRef } : null);
  }
  static newTabId = () => randomUUID();
}
