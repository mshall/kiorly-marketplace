import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PersonaService } from '../passport-v2-g4/passport-v2-g4-public';
import { partitionKey } from '../passport-v2-g4/passport-v2-g4-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { decideRedeem, isIntentRef, isObjectRef, issueWindow, newIntentRef, partnerMayIssue, refHash, type CallerContext, type IntentOutcome } from './link-intent-core';
import { entryFor, isIntentKind, linkPathFor, type IntentKind } from './route-registry-core';
import { CommsDeviceRegistry } from '../common/ports/comms-device-registry';

const SAFE_TAB = /^[A-Za-z0-9_-]{1,64}$/;
const audit = (prisma: Pick<PrismaService, 'auditLog'>, actor: string, action: string, id: string, metadata: Record<string, unknown>) =>
  prisma.auditLog.create({ data: { actor, action: `passport_v3.${action}`, resource: 'link_intent', resourceId: id, metadata: metadata as never } });

/**
 * PASSPORT V3 section 09: opaque link intents. The service never trusts the client for who the caller is or in which context: the account comes from the token, the acting
 * persona from the server-side acting session of the tab, delegations from the relationship registry (PersonaService.grants). It changes state ONLY in `redeem` with `confirmed`
 * for a one-time claim, and in issue/revoke. Preview (public) is a constant response and does not touch the database.
 */
@Injectable()
export class LinkIntentService {
  constructor(private readonly prisma: PrismaService, private readonly personas: PersonaService, private readonly devices: CommsDeviceRegistry) {}

  /** Issue for a product or the platform. The raw reference is returned ONCE; only its hash is stored. A new issue supersedes live intents for the same object. */
  async issue(issuer: { orgId: string | null; product: string | null; actor: string }, b: { kind: string; objectRef: string; patientSub?: string | null; ttlMs?: number }, now = new Date()) {
    if (!isIntentKind(b.kind)) throw badRequest('INVALID_KIND', 'kind is not supported');
    const kind: IntentKind = b.kind; const e = entryFor(kind);
    if (issuer.product && !partnerMayIssue(issuer.product, kind)) throw forbidden('KIND_NOT_ALLOWED_FOR_PRODUCT', 'This product may not issue that kind of link');
    if (!isObjectRef(b.objectRef)) throw badRequest('INVALID_OBJECT_REF', 'objectRef must be an opaque identifier');
    if (e.subjectBound && (!b.patientSub || typeof b.patientSub !== 'string' || b.patientSub.length > 200)) throw badRequest('PATIENT_REQUIRED', 'This kind of link belongs to one patient');
    if (!e.subjectBound && b.patientSub) throw badRequest('PATIENT_NOT_ALLOWED', 'An invitation is not bound to a patient before it is claimed');
    const ref = newIntentRef(); const expiresAt = issueWindow(kind, now, b.ttlMs);
    const row = await this.prisma.$transaction(async (tx) => {
      const sup = await tx.passportV3LinkIntent.updateMany({ where: { issuerOrgId: issuer.orgId, kind, objectRef: b.objectRef, subjectSub: b.patientSub ?? null, state: 'ISSUED', expiresAt: { gt: now } }, data: { state: 'REVOKED', revokedAt: now, revokeReason: 'SUPERSEDED' } });
      const r = await tx.passportV3LinkIntent.create({ data: { refHash: refHash(ref), kind, source: e.source, subjectSub: b.patientSub ?? null, objectRef: b.objectRef, issuerOrgId: issuer.orgId, minBuild: e.nativeBuild ?? 1, expiresAt } });
      await audit(tx as never, issuer.actor, 'intent.issue', r.id, { kind, superseded: sup.count });
      return r;
    });
    return { id: row.id, ref, path: linkPathFor(ref), expiresAt, oneTime: e.oneTime, channels: e.channels };
  }

  async revoke(issuerOrgId: string | null, id: string, actor: string, reason = 'ISSUER_REVOKED', now = new Date()) {
    const r = await this.prisma.passportV3LinkIntent.findUnique({ where: { id } });
    if (!r || r.issuerOrgId !== issuerOrgId) throw notFound('NOT_FOUND', 'Link not found'); // another organisation's link is indistinguishable from a missing one
    if (r.state === 'REVOKED') return { id, state: 'REVOKED', changed: false };
    const n = await this.prisma.passportV3LinkIntent.updateMany({ where: { id, state: { not: 'REVOKED' } }, data: { state: 'REVOKED', revokedAt: now, revokeReason: reason.slice(0, 60) } });
    await audit(this.prisma, actor, 'intent.revoke', id, { reason: reason.slice(0, 60) });
    return { id, state: 'REVOKED', changed: n.count === 1 };
  }

  /** Acting context of the tab as the server recorded it. No acting session = the default personal context of the signed-in account. */
  private async context(u: AuthUser, tabId: string | undefined, now: Date) {
    if (tabId && SAFE_TAB.test(tabId) && u.sid) {
      const s = await this.prisma.pv2ActingSession.findFirst({ where: { sub: u.sub, sid: u.sid, tabId, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' } });
      if (s) return { persona: s.persona as CallerContext['persona'], subjectRef: s.subjectRef };
    }
    return { persona: 'PERSONAL' as const, subjectRef: u.sub };
  }

  /** REDEEM: revalidate everything now. Returns the destination route only when every check passes; nothing is executed by this call. */
  async redeem(u: AuthUser, b: { ref: string; tabId?: string; build?: number | null; confirmed?: boolean }, now = new Date()): Promise<IntentOutcome> {
    if (!isIntentRef(b.ref)) throw badRequest('INVALID_REF', 'Not a Kiorly link reference');
    if (b.build != null && (!Number.isInteger(b.build) || b.build < 0)) throw badRequest('INVALID_BUILD', 'build must be a non-negative integer');
    const row = await this.prisma.passportV3LinkIntent.findUnique({ where: { refHash: refHash(b.ref) } });
    if (!row) return { ok: false, code: 'NOT_FOUND' };
    const [ctx, grants] = await Promise.all([this.context(u, b.tabId, now), this.personas.grants(u, now)]);
    const caller: CallerContext = { now, sub: u.sub, persona: ctx.persona, subjectRef: ctx.subjectRef, build: b.build ?? null, delegations: grants.delegations.map((d) => ({ principalSub: d.principalSub, scopes: d.scope, validTo: d.validTo })), confirmed: b.confirmed === true };
    const out = decideRedeem({ kind: row.kind as IntentKind, state: row.state as 'ISSUED' | 'REDEEMED' | 'REVOKED', expiresAt: row.expiresAt, subjectSub: row.subjectSub, objectRef: row.objectRef, redeemedBySub: row.redeemedBySub, minBuild: row.minBuild }, caller);
    if (out.ok && out.consume) {
      // Compare-and-set: two devices racing for the same one-time claim cannot both win.
      const n = await this.prisma.passportV3LinkIntent.updateMany({ where: { id: row.id, state: 'ISSUED' }, data: { state: 'REDEEMED', redeemedBySub: u.sub, redeemedAt: now } });
      if (n.count !== 1) {
        const again = await this.prisma.passportV3LinkIntent.findUnique({ where: { id: row.id } });
        return again?.redeemedBySub === u.sub ? { ...out, consume: false, replay: true } : { ok: false, code: 'ALREADY_REDEEMED' };
      }
      await audit(this.prisma, `patient:${u.sub}`, 'intent.redeem', row.id, { kind: row.kind, viaDelegation: out.viaDelegation });
    } else if (!out.ok && ['WRONG_SUBJECT', 'DELEGATION_INVALID', 'ALREADY_REDEEMED'].includes(out.code)) {
      await audit(this.prisma, `patient:${u.sub}`, 'intent.denied', row.id, { kind: row.kind, code: out.code });
    }
    // The owner of the object is never named in a refusal.
    return out;
  }

  // ───────── push bindings ─────────
  /** Bind one of MY devices to the acting context of this tab. Another person's device id is refused. */
  async bindDevice(u: AuthUser, b: { deviceTokenId: string; tabId?: string }, now = new Date()) {
    // W1 slice 3 (Q-702): id + sub ownership check through the comms owner port; another subject's / revoked device reads as missing (404).
    const dev = await this.devices.deviceById(String(b.deviceTokenId ?? ''), u.sub);
    if (!dev) throw notFound('DEVICE_NOT_FOUND', 'Device not found');
    const c = await this.context(u, b.tabId, now);
    const partition = partitionKey({ sub: u.sub, persona: c.persona!, subjectRef: c.subjectRef! });
    const row = await this.prisma.passportV3PushBinding.upsert({ where: { deviceTokenId_partition: { deviceTokenId: dev.id, partition } }, create: { deviceTokenId: dev.id, sub: u.sub, partition }, update: { clearedAt: null, clearReason: null, boundAt: now } });
    return { id: row.id, partition };
  }
  /**
   * Logout clears every binding of the account; a persona change clears the partition being LEFT (the client sends the `partition` it got from `personas/switch` for the context it leaves,
   * otherwise the tab's current one). It only ever touches this account's rows. The client clears its pending reference at the same moment.
   */
  async clearBindings(u: AuthUser, b: { scope: 'LOGOUT' | 'PERSONA_CHANGE'; tabId?: string; partition?: string }, now = new Date()) {
    if (b.scope !== 'LOGOUT' && b.scope !== 'PERSONA_CHANGE') throw badRequest('INVALID_SCOPE', 'scope must be LOGOUT or PERSONA_CHANGE');
    let partition: string | undefined;
    if (b.scope === 'PERSONA_CHANGE') {
      if (b.partition !== undefined && !/^[0-9a-f]{24}$/.test(b.partition)) throw badRequest('INVALID_PARTITION', 'partition is not valid');
      const c = await this.context(u, b.tabId, now);
      partition = b.partition ?? partitionKey({ sub: u.sub, persona: c.persona!, subjectRef: c.subjectRef! });
    }
    const n = await this.prisma.passportV3PushBinding.updateMany({ where: { sub: u.sub, clearedAt: null, ...(partition ? { partition } : {}) }, data: { clearedAt: now, clearReason: b.scope } });
    await audit(this.prisma, `patient:${u.sub}`, 'push.clear', u.sub, { scope: b.scope, count: n.count });
    return { cleared: n.count, scope: b.scope };
  }
}
