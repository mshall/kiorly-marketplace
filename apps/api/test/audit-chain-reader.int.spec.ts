import { createCtx, TestCtx } from './harness';
import { auditOutbox } from '@kiorly/platform/audit-outbox';
import { MarketplaceAuditChainReaderModule } from '../src/audit-chain-reader/marketplace-audit-chain-reader';

/**
 * P12-30-F1 / Q-040 acceptance A8: the Marketplace legal dashboard `auditSeal` card reads the OWNER `auditChain.latest({ chain: 'kiorly' })` read op through the
 * bound `AUDIT_CHAIN_READER` (`KIORLY_AUDIT_CHAIN_READER`) and never the local `AuditChainCheckpoint` table.
 *
 * The suite binds the TOKEN with the real `MarketplaceAuditChainReaderModule.forRoot({ env, reader })` (the same `@Global` module AppModule imports only when
 * `SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE=true`; the `reader` override stands in for `RemoteAuditChainReader` here — the signed-port adapter and its fail-closed
 * mapping are covered by the BC unit spec and the binding unit spec). A local stale checkpoint fixture (kiorly 2 / comms 99) must never leak into the card.
 *  - owner kiorly seq 4 / comms seq 9 mismatch fixture: card shows owner kiorly seq 4 and upToAt 2027-01-01 (F-1 fixed), reader asked for `kiorly` only;
 *  - owner unreachable (typed AuditOwnerUnavailableError): explicit `{ id:'auditSeal', state:'unavailable', figures: [] }`, never null/0/[] as "never sealed";
 *  - owner reachable, kiorly chain has no checkpoint yet (reader answers null): card shows lastSealSeq null + sealedUpTo null and no unavailable state;
 *  - other legal dashboard sections are unchanged; the owner-only AUDIT_CHAIN_OWNER remains unbound on the Marketplace.
 */
const SECRET = Array.from({ length: 48 }, (_, i) => '0123456789abcdef'[(i * 3 + 7) % 16]).join(''); // synthetic test-only pair secret
const REMOTE_ENV = {
  SEPARATION_PORT_AUDIT_CHAIN_READER_REMOTE: 'true',
  SEPARATION_PEER_SHARED_URL: 'http://shared.invalid',
  SEPARATION_PORT_SECRET: SECRET,
  SEPARATION_PORT_CALLER: 'marketplace',
  KIORLY_SERVICE_ROLE: 'marketplace',
};
const KIORLY_AT = new Date('2027-01-01T00:00:00.000Z');
const COMMS_AT = new Date('2027-02-01T00:00:00.000Z');
type Chain = 'kiorly' | 'comms';
type Answer = (chain: Chain) => Promise<auditOutbox.AuditChainLatest | null>;

let ownerAnswer: Answer;
const ownerReader = { latest: jest.fn(async (input: { chain: Chain }) => ownerAnswer(input.chain)) };
let c: TestCtx;

beforeAll(async () => {
  c = await createCtx({ extraImports: [MarketplaceAuditChainReaderModule.forRoot({ env: REMOTE_ENV, reader: ownerReader as never })] });
});
afterAll(async () => { await c.close(); });
beforeEach(async () => {
  await c.reset();
  ownerReader.latest.mockClear();
  ownerAnswer = async (chain) => (chain === 'kiorly'
    ? { orgId: 'kiorly', seq: 4, upToAt: KIORLY_AT, rowCount: 40 }
    : { orgId: 'comms', seq: 9, upToAt: COMMS_AT, rowCount: 90 });
});

const localCheckpoint = (orgId: Chain, seq: number, at: Date) =>
  c.prisma.auditChainCheckpoint.create({ data: { orgId, seq, upToAt: at, upToId: `cp_${orgId}_${seq}`, rowCount: seq, chainHash: `hash_${orgId}_${seq}`, prevChainHash: seq === 1 ? 'genesis' : `hash_${orgId}_${seq - 1}` } });

const legalSeal = async () => {
  const sa = await c.as('sa_dash_legal_reader', { roles: ['super_admin'] });
  const res = await c.http().get('/api/v1/admin/internal/dashboards/legal?brand=kiorly').set(sa).expect(200);
  const sections = res.body.sections as Array<{ id: string; state?: string; figures: Array<{ key: string; value: unknown }> }>;
  return sections;
};

describe('P12-30-F1 Marketplace legal auditSeal card with the owner auditChain.latest reader bound', () => {
  it('binds AUDIT_CHAIN_READER (KIORLY_AUDIT_CHAIN_READER) to the injected owner reader; the owner-only AUDIT_CHAIN_OWNER stays unbound on the Marketplace', () => {
    expect(auditOutbox.AUDIT_CHAIN_READER).toBe('KIORLY_AUDIT_CHAIN_READER');
    expect(c.app.get(auditOutbox.AUDIT_CHAIN_READER, { strict: false })).toBe(ownerReader);
    expect(() => c.app.get(auditOutbox.AUDIT_CHAIN_OWNER, { strict: false })).toThrow();
  });

  it('F-1 mismatch fixture: owner kiorly seq 4 / comms seq 9 and local stale rows kiorly 2 / comms 99 -> card shows owner kiorly seq 4 and upToAt 2027-01-01, never comms or the local table', async () => {
    await localCheckpoint('kiorly', 2, new Date('2026-06-01T00:00:00.000Z'));
    await localCheckpoint('comms', 99, new Date('2027-03-01T00:00:00.000Z'));
    const sections = await legalSeal();
    expect(sections.map((s) => s.id)).toEqual(['dpaStatus', 'auditSeal', 'regulatoryChecklist']); // the other sections are unchanged
    const seal = sections.find((s) => s.id === 'auditSeal')!;
    expect(seal).toEqual({
      id: 'auditSeal',
      figures: [
        { key: 'lastSealSeq', value: 4 },
        { key: 'sealedUpTo', value: '2027-01-01' },
      ],
    });
    // the owner kiorly read op was asked once with the whole-log chain only; the local rows (9, 99, 2027-03-01, 2026-06-01) never leak into the card
    expect(ownerReader.latest).toHaveBeenCalledTimes(1);
    expect(ownerReader.latest).toHaveBeenCalledWith({ chain: 'kiorly' });
    expect(JSON.stringify(seal)).not.toContain('99');
    expect(JSON.stringify(seal)).not.toContain('2027-03-01');
    expect(JSON.stringify(seal)).not.toContain('2026-06-01');
    expect(JSON.stringify(seal)).not.toContain('unavailable');
  });

  it('owner unavailable (typed AuditOwnerUnavailableError): auditSeal is explicitly unavailable, never null/0/[] as "never sealed"; other sections unchanged', async () => {
    ownerAnswer = async () => { throw new auditOutbox.AuditOwnerUnavailableError(new Error('PORT_TIMEOUT')); };
    const sections = await legalSeal();
    expect(sections.map((s) => s.id)).toEqual(['dpaStatus', 'auditSeal', 'regulatoryChecklist']);
    expect(sections.find((s) => s.id === 'auditSeal')).toEqual({ id: 'auditSeal', state: 'unavailable', figures: [] });
    expect(sections.find((s) => s.id === 'dpaStatus')).toMatchObject({ state: 'not_built' });
    expect(sections.find((s) => s.id === 'regulatoryChecklist')!.figures).toEqual([]);
    expect(ownerReader.latest).toHaveBeenCalledWith({ chain: 'kiorly' });
  });

  it('owner reachable and the kiorly chain has no checkpoint yet (reader answers null): card shows lastSealSeq null and sealedUpTo null, never the unavailable state', async () => {
    await localCheckpoint('comms', 9, COMMS_AT); // a local comms row must not turn into "sealed"
    ownerAnswer = async () => null;
    const seal = (await legalSeal()).find((s) => s.id === 'auditSeal')!;
    expect(seal).toEqual({
      id: 'auditSeal',
      figures: [
        { key: 'lastSealSeq', value: null },
        { key: 'sealedUpTo', value: null },
      ],
    });
    expect(seal.state).toBeUndefined();
    expect(ownerReader.latest).toHaveBeenCalledWith({ chain: 'kiorly' });
  });
});
