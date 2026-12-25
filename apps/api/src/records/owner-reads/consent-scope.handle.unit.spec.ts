import { SERVICE_HANDLE_EXPOSURE } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { CONTRACTS_2_20_TGZ, fixture, schemaOf } from '../../served-handles/d09-contract';
import { CONSENT_SCOPES, CONSENT_SCOPE_SUBS_MAX, ConsentScopeHandle } from './consent-scope.handle';

/** consent.revoked-scope.v1 (kiorly-contracts 2.20.0): the marketplace-served revoked-scope read, answered against the contract schema and fixtures. Synthetic data only. */
type C = { sub: string; scope: string; granted: boolean };
function mk(rows: C[]) {
  const count = jest.fn(async (q: any) => rows.filter((r) => q.where.sub.in.includes(r.sub) && r.scope === q.where.scope && r.granted === q.where.granted).length);
  return { h: new ConsentScopeHandle({ recordShareConsent: { count } } as never), count };
}
const schema = schemaOf('kiorly-consent-scope.v1.openapi.json', 'ConsentRevokedScope', CONTRACTS_2_20_TGZ);
const bad = { status: 400, response: expect.objectContaining({ code: 'CONSENT_SCOPE_INVALID_REQUEST' }) };

describe('consentScope.isRevoked', () => {
  it('is true when at least one linked account explicitly withdrew the scope; an account that never decided is not revoked', async () => {
    const { h } = mk([{ sub: 'a1', scope: 'LAB_RESULTS', granted: true }, { sub: 'a2', scope: 'LAB_RESULTS', granted: false }]);
    expect((await h.isRevoked({ subs: ['a1', 'a2'], scope: 'LAB_RESULTS' })).revoked).toBe(true);
    expect((await h.isRevoked({ subs: ['a1'], scope: 'LAB_RESULTS' })).revoked).toBe(false);
    expect((await h.isRevoked({ subs: ['a3-never-decided'], scope: 'LAB_RESULTS' })).revoked).toBe(false);
  });
  it('is scoped: a withdrawal of another scope or of an account that is not in the list does not count', async () => {
    const { h } = mk([{ sub: 'a2', scope: 'PRESCRIPTIONS', granted: false }, { sub: 'other', scope: 'LAB_RESULTS', granted: false }]);
    expect((await h.isRevoked({ subs: ['a1', 'a2'], scope: 'LAB_RESULTS' })).revoked).toBe(false);
    expect((await h.isRevoked({ subs: ['a2'], scope: 'PRESCRIPTIONS' })).revoked).toBe(true);
  });
  it('answers exactly one boolean and asOf: no count, no account, no row (a count would tell which account revoked)', async () => {
    const { h } = mk([{ sub: 'a1', scope: 'LAB_RESULTS', granted: false }, { sub: 'a2', scope: 'LAB_RESULTS', granted: false }]);
    const a = await h.isRevoked({ subs: ['a1', 'a2'], scope: 'LAB_RESULTS' });
    expect(Object.keys(a).sort()).toEqual(['asOf', 'revoked']);
    expect(JSON.stringify(a)).not.toMatch(/a1|a2|count/);
  });
  it('the answer validates against the contract schema and matches the contract fixtures', async () => {
    const { h } = mk([{ sub: 'a1', scope: 'LAB_RESULTS', granted: false }]);
    expect(schema(await h.isRevoked({ subs: ['a1'], scope: 'LAB_RESULTS' }))).toEqual({ ok: true, errors: [] });
    const f = (n: string) => fixture('consent-revoked-scope-v1', n, CONTRACTS_2_20_TGZ);
    expect(schema(f('revoked')).ok).toBe(true); expect(schema(f('not-revoked')).ok).toBe(true);
    expect({ ...(await h.isRevoked({ subs: ['a1'], scope: 'LAB_RESULTS' })), asOf: 'x' }).toEqual({ ...f('revoked'), asOf: 'x' });
  });
  it('the scope list is the contract list and the account limit is 10', () => {
    expect([...CONSENT_SCOPES]).toEqual(['VISIT_SUMMARY', 'PRESCRIPTIONS', 'LAB_RESULTS', 'SHARE_WITH_OTHER_CLINICS']); expect(CONSENT_SCOPE_SUBS_MAX).toBe(10);
  });
  it.each([
    ['no input', undefined], ['no subs', { scope: 'LAB_RESULTS' }], ['subs empty', { subs: [], scope: 'LAB_RESULTS' }], ['11 accounts (never truncated)', { subs: Array.from({ length: 11 }, (_, i) => `a${i}`), scope: 'LAB_RESULTS' }],
    ['subs not an array', { subs: 'a1', scope: 'LAB_RESULTS' }], ['empty account', { subs: [''], scope: 'LAB_RESULTS' }], ['account not a string', { subs: [7], scope: 'LAB_RESULTS' }], ['account too long', { subs: ['x'.repeat(129)], scope: 'LAB_RESULTS' }],
    ['no scope', { subs: ['a1'] }], ['unknown scope', { subs: ['a1'], scope: 'EVERYTHING' }], ['scope lower case', { subs: ['a1'], scope: 'lab_results' }],
  ])('rejects %s with a typed 400 before any read', async (_n, input) => {
    const { h, count } = mk([]);
    await expect(h.isRevoked(input as never)).rejects.toMatchObject(bad); expect(count).not.toHaveBeenCalled();
  });
  it('accepts exactly 10 accounts, counts a repeated account once, and a database failure is not swallowed (typed 503 at the port, the caller blocks)', async () => {
    const { h, count } = mk([]);
    await expect(h.isRevoked({ subs: Array.from({ length: 10 }, (_, i) => `a${i}`), scope: 'LAB_RESULTS' })).resolves.toMatchObject({ revoked: false });
    await h.isRevoked({ subs: ['a1', 'a1', 'a1'], scope: 'LAB_RESULTS' }); expect(count.mock.calls[1][0].where.sub.in).toEqual(['a1']);
    const failing = new ConsentScopeHandle({ recordShareConsent: { count: async () => { throw new Error('db down'); } } } as never);
    await expect(failing.isRevoked({ subs: ['a1'], scope: 'LAB_RESULTS' })).rejects.toThrow('db down');
  });
  it('the read is a count of granted=false rows only, never a write', async () => {
    const { h, count } = mk([]); await h.isRevoked({ subs: ['a1'], scope: 'LAB_RESULTS' });
    expect(count.mock.calls[0][0]).toEqual({ where: { sub: { in: ['a1'] }, scope: 'LAB_RESULTS', granted: false } });
  });
});

describe('consentScope exposure (platform catalogue) matches this implementation', () => {
  it('one read `isRevoked`, no command, strict (no soft default), own SVC token', () => {
    const ex = SERVICE_HANDLE_EXPOSURE.consentScope;
    expect(ex.zone).toBe('MARKETPLACE'); expect(ex.read).toEqual(['isRevoked']); expect(ex.command).toEqual([]); expect(ex.soft).toBeUndefined();
    expect(typeof (SVC as Record<string, unknown>).consentScope).toBe('symbol');
    expect(Object.getOwnPropertyNames(ConsentScopeHandle.prototype).filter((m) => m !== 'constructor')).toEqual(['isRevoked']);
  });
});
