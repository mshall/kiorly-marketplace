/**
 * G01 lane marketplace-boundary (S12): an approved export and the access history work without exposing another organisation.
 * Synthetic data only; the ContinuityService is the production class over an in-memory store (no database).
 *
 *  - a partner organisation reads only the records named in a share that names IT; another organisation, an unknown share, a revoked and an
 *    expired share all end in the same uniform "not available" answer and no record is gathered for them;
 *  - the owner's access history and data export never carry another organisation's identity or any record content.
 * Red-first: each rule has a counter-case that fails if the guard were removed (organisation not named, revoked, delegate asking for the history).
 */
import { ContinuityService } from './continuity.service';

type Share = { id: string; ownerSub: string; person: string; recipientKind: 'PERSON' | 'ORGANISATION'; recipientRef: string; recordIds: string[]; purpose: string; revokedAt: Date | null; expiresAt: Date; createdAt: Date };
type AccessRow = { ownerSub: string; person: string; actorSub: string; actorRole: string; action: string; outcome: string; code: string | null; grantId: string | null; at: Date };

const NOW = new Date('2027-01-10T10:00:00Z');
const share = (o: Partial<Share> = {}): Share => ({ id: 'sh1', ownerSub: 'owner-1', person: 'self:owner-1', recipientKind: 'ORGANISATION', recipientRef: 'org-a', recordIds: ['rec-1'], purpose: 'CONTINUITY_OF_CARE', revokedAt: null, expiresAt: new Date('2027-02-10T00:00:00Z'), createdAt: NOW, ...o });

function build(shares: Share[], access: AccessRow[] = []) {
  const events: Array<Record<string, unknown>> = [];
  const wheres: Array<Record<string, unknown>> = [];
  const prisma = {
    recordShareGrant: {
      findUnique: async ({ where }: { where: { id: string } }) => shares.find((s) => s.id === where.id) ?? null,
      findMany: async ({ where }: { where: { recipientKind: string; recipientRef: { in: string[] }; revokedAt: null; expiresAt: { gt: Date } } }) => {
        wheres.push(where);
        return shares.filter((s) => s.recipientKind === where.recipientKind && where.recipientRef.in.includes(s.recipientRef) && !s.revokedAt && s.expiresAt > where.expiresAt.gt);
      },
    },
    recordAccessEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => { events.push(data); return data; },
      findMany: async ({ where }: { where: { ownerSub: string; person?: string } }) => {
        wheres.push(where);
        return access.filter((e) => e.ownerSub === where.ownerSub && (where.person === undefined || e.person === where.person));
      },
    },
  };
  const flags = { assertEnabled: async () => undefined };
  const exporters: Record<string, (sub: string) => Promise<unknown>> = {};
  const patients = { registerExport: (k: string, f: (sub: string) => Promise<unknown>) => { exporters[k] = f; }, registerAnonymizer: () => undefined };
  const guardians = { guardianFacts: async () => ({ linked: true, expired: false, code: 'OK' }) } as never;
  const svc = new ContinuityService(prisma as never, flags as never, patients as never, { findMany: async () => [] } as never, guardians, { listBySubject: async () => ({ items: [] }) } as never);
  const gathered: string[] = [];
  (svc as unknown as { gather: (sub: string) => Promise<unknown[]> }).gather = async (sub: string) => {
    gathered.push(sub);
    return [
      { id: 'rec-1', category: 'VISITS', groupKey: 'visit:1', version: 1, at: NOW, status: 'COMPLETED', sourceType: 'CLINIC', facilityRef: 'clinic-1', title: 'Synthetic visit', person: 'self:owner-1' },
      { id: 'rec-2', category: 'RESULTS', groupKey: 'lab:2', version: 1, at: NOW, status: 'RELEASED', sourceType: 'LAB', facilityRef: 'lab-1', title: 'Synthetic result not named in the share', person: 'self:owner-1' },
    ];
  };
  return { svc, events, wheres, gathered, exporters, prisma };
}

describe('S12 partner view of a share is limited to the organisation the share names', () => {
  it('the named organisation reads exactly the named records and the owner history records the view', async () => {
    const t = build([share()]);
    const out = await t.svc.partnerViewShared(['org-a'], 'org-a', 'sh1', NOW);
    expect(out.items.map((i: { id: string }) => i.id)).toEqual(['rec-1']);
    expect(JSON.stringify(out)).not.toContain('Synthetic result not named');
    expect(t.events).toHaveLength(1);
    expect(t.events[0]).toMatchObject({ ownerSub: 'owner-1', actorSub: 'org:org-a', outcome: 'ALLOWED', grantId: 'sh1' });
  });

  it('another organisation gets the uniform answer, no record is gathered and no event names it against the owner', async () => {
    const t = build([share()]);
    await expect(t.svc.partnerViewShared(['org-b'], 'org-b', 'sh1', NOW)).rejects.toMatchObject({ response: expect.anything() });
    expect(t.gathered).toEqual([]);
    expect(t.events).toEqual([]);
  });

  it('unknown, revoked and expired shares are indistinguishable for the caller; only the owner history keeps the reason', async () => {
    const t = build([share({ id: 'rev', revokedAt: new Date('2027-01-01T00:00:00Z') }), share({ id: 'exp', expiresAt: new Date('2027-01-05T00:00:00Z') })]);
    const msgs: string[] = [];
    for (const id of ['nope', 'rev', 'exp']) {
      try { await t.svc.partnerViewShared(['org-a'], 'org-a', id, NOW); msgs.push('ALLOWED'); } catch (e) { msgs.push(JSON.stringify((e as { response?: unknown }).response ?? String(e))); }
    }
    expect(new Set(msgs).size).toBe(1);
    expect(msgs[0]).not.toBe('ALLOWED');
    expect(t.gathered).toEqual([]);
    expect(t.events.map((e) => e.code).sort()).toEqual(['SHARE_EXPIRED', 'SHARE_REVOKED']);
  });

  it('a person recipient is not an organisation recipient: a share to a person is never readable through the partner route', async () => {
    const t = build([share({ id: 'p1', recipientKind: 'PERSON', recipientRef: 'org-a' })]);
    await expect(t.svc.partnerViewShared(['org-a'], 'org-a', 'p1', NOW)).rejects.toBeDefined();
    expect(t.gathered).toEqual([]);
  });

  it('the partner list holds only active shares that name one of the authenticated organisations', async () => {
    const t = build([share({ id: 'a' }), share({ id: 'b', recipientRef: 'org-b' }), share({ id: 'c', revokedAt: new Date('2027-01-01T00:00:00Z') })]);
    const list = await t.svc.partnerShares(['org-a'], NOW);
    expect(list.map((s: { id: string }) => s.id)).toEqual(['a']);
    expect(t.wheres[0]).toMatchObject({ recipientKind: 'ORGANISATION', revokedAt: null });
  });
});

describe('S12 the owner access history and export never carry another organisation or record content', () => {
  const rows: AccessRow[] = [
    { ownerSub: 'owner-1', person: 'self:owner-1', actorSub: 'org:org-a', actorRole: 'SHARE_RECIPIENT', action: 'VIEW_TIMELINE', outcome: 'ALLOWED', code: null, grantId: 'sh1', at: new Date('2027-01-09T10:00:00Z') },
    { ownerSub: 'owner-1', person: 'self:owner-1', actorSub: 'owner-1', actorRole: 'SELF', action: 'VIEW_TIMELINE', outcome: 'ALLOWED', code: null, grantId: null, at: new Date('2027-01-08T10:00:00Z') },
    { ownerSub: 'owner-2', person: 'self:owner-2', actorSub: 'org:org-b', actorRole: 'SHARE_RECIPIENT', action: 'VIEW_TIMELINE', outcome: 'ALLOWED', code: null, grantId: 'sh9', at: new Date('2027-01-07T10:00:00Z') },
  ];
  const owner = async (t: ReturnType<typeof build>) => {
    (t.svc as unknown as { acting: unknown }).acting = async () => ({ allowed: true, code: 'OK', relation: 'SELF', person: 'self:owner-1', ownerSub: 'owner-1', grantId: null });
  };

  it('the history is scoped to the owner and person, shows roles only, and exposes no organisation identity', async () => {
    const t = build([], rows); await owner(t);
    const out = await t.svc.accessHistory('owner-1', {});
    expect(t.wheres[0]).toEqual({ ownerSub: 'owner-1', person: 'self:owner-1' });
    expect(out).toHaveLength(2);
    for (const e of out) expect(Object.keys(e).sort()).toEqual(['action', 'actorRole', 'at', 'code', 'outcome', 'self', 'shareId']);
    const text = JSON.stringify(out);
    expect(text).not.toContain('org:'); expect(text).not.toContain('org-a'); expect(text).not.toContain('org-b'); expect(text).not.toContain('owner-2'); expect(text).not.toContain('sh9');
  });

  it('red-first counter-case: a delegate asking for the history is refused', async () => {
    const t = build([], rows);
    (t.svc as unknown as { acting: unknown }).acting = async () => ({ allowed: true, code: 'OK', relation: 'DELEGATE', person: 'self:owner-1', ownerSub: 'owner-1', grantId: 'g1' });
    await expect(t.svc.accessHistory('delegate-1', {})).rejects.toBeDefined();
    expect(t.wheres).toEqual([]);
  });

  it('the data export of the history is limited to the subject, carries four fields and no actor identity', async () => {
    const t = build([], rows);
    t.svc.onModuleInit();
    const exp = (await t.exporters['continuity']('owner-1')) as { accessHistory: Array<Record<string, unknown>> };
    expect(t.wheres[t.wheres.length - 1]).toMatchObject({ ownerSub: 'owner-1' });
    for (const e of exp.accessHistory) expect(Object.keys(e).sort()).toEqual(['action', 'actorRole', 'at', 'outcome']);
    expect(JSON.stringify(exp)).not.toMatch(/org-a|org-b|org:|owner-2/);
  });
});
