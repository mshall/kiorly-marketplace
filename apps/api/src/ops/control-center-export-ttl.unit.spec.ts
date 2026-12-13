import { describe, expect, it, beforeEach } from '@jest/globals';
import {
  CONTROL_CENTER_EXPORT_TTL_HOURS,
  CONTROL_CENTER_EXPORT_TTL_MS,
  buildExportAuditMetadata,
  clearExportArtifactsForTests,
  exportExpiresAt,
  exportSizeClass,
  getExportArtifact,
  isExportExpired,
  issueExportDownloadToken,
  putExportArtifact,
  verifyExportDownloadToken,
} from './control-center-export-ttl';

describe('Control Center export TTL + download audit (P0 §24 / §38-O)', () => {
  beforeEach(() => clearExportArtifactsForTests());

  it('documents TTL in hours (not days)', () => {
    expect(CONTROL_CENTER_EXPORT_TTL_HOURS).toBe(4);
    expect(CONTROL_CENTER_EXPORT_TTL_MS).toBe(4 * 60 * 60 * 1000);
    expect(CONTROL_CENTER_EXPORT_TTL_HOURS).toBeLessThan(24);
  });

  it('exportExpiresAt / isExportExpired respect the documented window', () => {
    const now = new Date('2026-12-13T10:00:00.000Z');
    const exp = exportExpiresAt(now);
    expect(exp.toISOString()).toBe('2026-12-13T14:00:00.000Z');
    expect(isExportExpired(exp, now)).toBe(false);
    expect(isExportExpired(exp, new Date('2026-12-13T13:59:59.000Z'))).toBe(false);
    expect(isExportExpired(exp, new Date('2026-12-13T14:00:00.000Z'))).toBe(true);
    expect(isExportExpired('not-a-date', now)).toBe(true);
  });

  it('exportSizeClass buckets by byte length', () => {
    expect(exportSizeClass(0)).toBe('XS');
    expect(exportSizeClass(10_239)).toBe('XS');
    expect(exportSizeClass(10_240)).toBe('S');
    expect(exportSizeClass(102_399)).toBe('S');
    expect(exportSizeClass(102_400)).toBe('M');
    expect(exportSizeClass(1_048_575)).toBe('M');
    expect(exportSizeClass(1_048_576)).toBe('L');
    expect(exportSizeClass(10_485_759)).toBe('L');
    expect(exportSizeClass(10_485_760)).toBe('XL');
  });

  it('buildExportAuditMetadata shape: actor/scope/rows/sizeClass — no PHI/payload', () => {
    const meta = buildExportAuditMetadata({
      exportId: 'cxe_test',
      scope: 'leads',
      rows: 12,
      byteLength: 50_000,
      expiresAt: new Date('2026-12-13T14:00:00.000Z'),
      outcome: 'GENERATED',
      truncated: false,
      markets: ['EG'],
    });
    expect(meta).toEqual({
      exportId: 'cxe_test',
      scope: 'leads',
      rows: 12,
      sizeClass: 'S',
      byteLength: 50_000,
      truncated: false,
      markets: ['EG'],
      expiresAt: '2026-12-13T14:00:00.000Z',
      ttlHours: 4,
      outcome: 'GENERATED',
    });
    const blob = JSON.stringify(meta);
    expect(blob).not.toMatch(/phone|email|contact|HYPERLINK|@|\+20/i);
    expect(Object.keys(meta).sort()).toEqual(
      ['byteLength', 'expiresAt', 'exportId', 'markets', 'outcome', 'rows', 'scope', 'sizeClass', 'truncated', 'ttlHours'].sort(),
    );
  });

  it('signed download token verifies then expires', () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const { token } = issueExportDownloadToken({
      exportId: 'cxe_abc',
      scope: 'leads',
      actor: 'ops_1',
      expiresAt,
    });
    const ok = verifyExportDownloadToken(token);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.claims.eid).toBe('cxe_abc');
      expect(ok.claims.actor).toBe('ops_1');
      expect(ok.claims.scope).toBe('leads');
    }
    expect(verifyExportDownloadToken('garbage')).toEqual({ ok: false, reason: 'MALFORMED' });
    const tampered = token.slice(0, -2) + 'xx';
    expect(verifyExportDownloadToken(tampered).ok).toBe(false);
    const past = issueExportDownloadToken({
      exportId: 'cxe_old',
      scope: 'leads',
      actor: 'ops_1',
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(verifyExportDownloadToken(past.token)).toEqual({ ok: false, reason: 'EXPIRED' });
  });

  it('in-memory artifact registry drops expired bodies (no warehouse)', () => {
    const createdAt = new Date('2026-12-13T10:00:00.000Z');
    const art = putExportArtifact({
      scope: 'leads',
      actor: 'ops_1',
      filename: 'x.csv',
      contentType: 'text/csv',
      body: 'a,b\n1,2\n',
      rows: 1,
      truncated: false,
      markets: ['EG'],
      createdAt,
      expiresAt: exportExpiresAt(createdAt),
    });
    expect(getExportArtifact(art.id, new Date('2026-12-13T13:00:00.000Z'))?.rows).toBe(1);
    expect(getExportArtifact(art.id, new Date('2026-12-13T14:00:00.000Z'))).toBeNull();
  });
});
