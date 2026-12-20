import { createHash } from 'node:crypto';
import type { Prisma } from '@kiorly/prisma-client';
import type { PrismaService, Tx } from '@kiorly/platform/prisma/prisma.service';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { RaRuleError } from './ra-rules';
import { STAFF_ROLES } from './ra.policy';

export const RA_FLAG = 'kiorly.revenue_assurance';
export type Db = Tx | PrismaService;

export const stable = (v: unknown): string => JSON.stringify(v, (_k, val) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val as object).sort(([a], [b]) => (a < b ? -1 : 1))) : val));
export const sha256 = (v: unknown) => createHash('sha256').update(stable(v)).digest('hex');

export const isStaff = (u: AuthUser) => u.roles.some((r) => STAFF_ROLES.includes(r));

export function rule<T>(fn: () => T): T {
  try { return fn(); } catch (e) {
    if (e instanceof RaRuleError) throw badRequest(e.code, e.message);
    throw e;
  }
}

export function parseDate(s: string, field: string): Date {
  const d = new Date(s);
  if (!/^\d{4}-\d{2}-\d{2}/.test(s) || Number.isNaN(d.getTime())) throw badRequest('INVALID_TIME', `${field} must be an ISO date or timestamp`);
  return d;
}

export function assertSecondPerson(maker: string | null | undefined, checker: string): void {
  if (maker === checker) throw forbidden('RA_MAKER_CANNOT_CHECK', 'a different person must approve');
}

export async function audit(db: Db, actor: string, action: string, resource: string, resourceId: string, metadata: Record<string, unknown> = {}) {
  await db.auditLog.create({ data: { actor, action, resource, resourceId, metadata: metadata as Prisma.InputJsonValue } });
}

export async function record(db: Db, type: string, aggregateType: string, aggregateId: string, data: Record<string, unknown>, dedupe: string) {
  await db.outboxEvent.create({ data: { type, aggregateType, aggregateId, target: 'INTERNAL', payload: data as Prisma.InputJsonValue, dedupeKey: `ra:${type}:${dedupe}`.slice(0, 190) } });
}

export const lock = (tx: Tx, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

export async function surgicalCase(db: Db, caseId: string) {
  const row = await db.surgicalCase.findUnique({ where: { id: caseId } });
  if (!row) throw notFound('SURGICAL_CASE_NOT_FOUND', 'Case not found');
  return row;
}

/** The organisations ops granted to this principal: a hospital (FACILITY scope) or an agency (AGENCY scope). */
export async function partyRefs(db: Db, sub: string): Promise<{ facility: string[]; agency: string[]; all: string[] }> {
  const rows = await db.surgicalActorScope.findMany({ where: { sub, active: true, kind: { in: ['FACILITY', 'AGENCY'] } }, select: { kind: true, ref: true } });
  const facility = rows.filter((r) => r.kind === 'FACILITY').map((r) => r.ref);
  const agency = rows.filter((r) => r.kind === 'AGENCY').map((r) => r.ref);
  return { facility, agency, all: [...facility, ...agency] };
}

export async function requireParty(db: Db, u: AuthUser, partyRef: string) {
  const refs = await partyRefs(db, u.sub);
  if (!refs.all.includes(partyRef)) throw forbidden('RA_PARTY_SCOPE', 'No scope for this organisation');
  return { kind: refs.agency.includes(partyRef) ? ('AGENCY' as const) : ('HOSPITAL' as const) };
}

/** Cases a partner may see: its facility's cases, or the cases it is the responsible agency of. Nothing else, and no search of any other record. */
export async function coveredCaseIds(db: Db, partyRef: string, kind: 'HOSPITAL' | 'AGENCY'): Promise<string[]> {
  if (kind === 'AGENCY') return (await db.raCase.findMany({ where: { agencyRef: partyRef }, select: { caseId: true } })).map((r) => r.caseId);
  return (await db.surgicalCase.findMany({ where: { facilityRef: partyRef }, select: { id: true } })).map((r) => r.id);
}

/** Creates the commercial face of a case once; a safe reference that carries no patient or internal identifier. */
export async function ensureRaCase(db: Db, caseId: string, actor: string, agencyRef?: string | null) {
  const existing = await db.raCase.findUnique({ where: { caseId } });
  if (existing) {
    if (agencyRef && existing.agencyRef && existing.agencyRef !== agencyRef) throw conflict('RA_AGENCY_ALREADY_BOUND', 'The responsible agency is changed through an attribution correction');
    if (agencyRef && !existing.agencyRef) return db.raCase.update({ where: { caseId }, data: { agencyRef } });
    return existing;
  }
  const c = await surgicalCase(db, caseId);
  const externalRef = `SC-${sha256(['ra-case', caseId]).slice(0, 12).toUpperCase()}`;
  return db.raCase.create({ data: { caseId, externalRef, market: c.market, agencyRef: agencyRef ?? null, openedBy: actor } });
}
