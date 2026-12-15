import {
  CMS_DAM_MALWARE_RESIDUAL,
  CMS_DAM_MAX_BYTES,
  damObjectKey,
  decodeStrictBase64,
  normalizeDamFolder,
  normalizeDamTags,
  sniffDamBytes,
  validateDamUploadBytes,
} from './control-center-cms-dam';

describe('R10-09 CMS DAM pure rules', () => {
  it('normalizes folders and tags', () => {
    expect(normalizeDamFolder('/Brand/Hero')).toEqual({ ok: true, folder: '/brand/hero' });
    expect(normalizeDamFolder('../etc').ok).toBe(false);
    expect(normalizeDamTags(['Hero', 'hero', 'summer-25']).ok).toBe(true);
    expect(normalizeDamTags(['BAD TAG']).ok).toBe(false);
  });

  it('decodes strict base64 only', () => {
    const ok = decodeStrictBase64(Buffer.from('hello').toString('base64'));
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.bytes.toString()).toBe('hello');
    expect(decodeStrictBase64('@@@').ok).toBe(false);
  });

  it('sniffs PNG/JPEG and refuses exe', () => {
    const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
    expect(sniffDamBytes(png).mime).toBe('image/png');
    const exe = Buffer.from('4d5a9000', 'hex');
    expect(sniffDamBytes(exe).mime).toBeNull();
  });

  it('validates upload bytes: signature + size + clinical refusal', () => {
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 1)]);
    const ok = validateDamUploadBytes({
      filename: 'hero.png',
      declaredMime: 'image/png',
      bytes: png,
    });
    expect(ok.ok).toBe(true);
    expect(ok.mimeType).toBe('image/png');

    const clinical = validateDamUploadBytes({
      filename: 'scan.dcm',
      declaredMime: 'image/png',
      bytes: png,
      clinicalAttachment: true,
    });
    expect(clinical.ok).toBe(false);

    const mismatch = validateDamUploadBytes({
      filename: 'hero.jpg',
      declaredMime: 'image/jpeg',
      bytes: png,
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.issues.some((i) => i.code === 'MIME_MISMATCH')).toBe(true);

    const huge = validateDamUploadBytes({
      filename: 'huge.png',
      declaredMime: 'image/png',
      bytes: Buffer.concat([png, Buffer.alloc(CMS_DAM_MAX_BYTES)]),
    });
    expect(huge.ok).toBe(false);
  });

  it('builds durable object keys and documents malware residual', () => {
    expect(damObjectKey({ product: 'marketplace', market: 'EG', assetId: 'cmsa_1', version: 2, ext: 'png' }))
      .toBe('control-center/cms-dam/marketplace/EG/cmsa_1/v2.png');
    expect(CMS_DAM_MALWARE_RESIDUAL).toMatch(/MockMalwareScanner/);
  });
});
