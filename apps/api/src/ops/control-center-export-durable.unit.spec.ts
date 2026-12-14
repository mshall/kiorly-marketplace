import { describe, expect, it, beforeEach, afterEach } from '@jest/globals';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearDurableExportArtifactsForTests,
  deleteDurableExportArtifact,
  durableExportStorageEnabled,
  exportArtifactStorageKey,
  readDurableExportArtifact,
  writeDurableExportArtifact,
} from './control-center-export-durable';
import { exportExpiresAt, exportSizeClass, newExportId } from './control-center-export-ttl';

describe('Control Center durable export storage', () => {
  const prevStorageDir = process.env.STORAGE_LOCAL_DIR;
  const prevStorageMode = process.env.STORAGE_MODE;
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'kx-cc-export-dur-'));
    process.env.STORAGE_LOCAL_DIR = tmpRoot;
    process.env.STORAGE_MODE = 'local';
    clearDurableExportArtifactsForTests();
  });

  afterEach(() => {
    clearDurableExportArtifactsForTests();
    if (prevStorageDir === undefined) delete process.env.STORAGE_LOCAL_DIR;
    else process.env.STORAGE_LOCAL_DIR = prevStorageDir;
    if (prevStorageMode === undefined) delete process.env.STORAGE_MODE;
    else process.env.STORAGE_MODE = prevStorageMode;
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('writes encrypted body under shared object-store prefix and reads it back', () => {
    expect(durableExportStorageEnabled()).toBe(true);
    const id = newExportId();
    const createdAt = new Date('2026-12-14T01:00:00.000Z');
    const body = 'phone_hash,market\nSYN,EG\n';
    const meta = writeDurableExportArtifact({
      id,
      scope: 'leads',
      actor: 'ops_1',
      filename: 'leads.csv',
      contentType: 'text/csv',
      body,
      rows: 1,
      byteLength: Buffer.byteLength(body, 'utf8'),
      sizeClass: exportSizeClass(Buffer.byteLength(body, 'utf8')),
      truncated: false,
      markets: ['EG'],
      createdAt,
      expiresAt: exportExpiresAt(createdAt),
    });
    expect(meta.storageKey).toBe(exportArtifactStorageKey(id));
    expect(existsSync(join(tmpRoot, `${meta.storageKey}.body`))).toBe(true);
    expect(existsSync(join(tmpRoot, `${meta.storageKey}.meta.json`))).toBe(true);
    // Ciphertext must not contain plaintext CSV
    const cipher = readFileSync(join(tmpRoot, `${meta.storageKey}.body`));
    expect(cipher.includes(Buffer.from('phone_hash'))).toBe(false);
    const roundTrip = readDurableExportArtifact(id);
    expect(roundTrip?.body).toBe(body);
    expect(roundTrip?.markets).toEqual(['EG']);
  });

  it('rejects unsafe artifact ids for storage keys', () => {
    expect(() => exportArtifactStorageKey('../etc/passwd')).toThrow(/invalid/);
  });

  it('deleteDurableExportArtifact removes both meta and body', () => {
    const id = newExportId();
    const createdAt = new Date();
    writeDurableExportArtifact({
      id,
      scope: 'leads',
      actor: 'ops_1',
      filename: 'x.csv',
      contentType: 'text/csv',
      body: 'x\n',
      rows: 1,
      byteLength: 2,
      sizeClass: 'XS',
      truncated: false,
      markets: ['EG'],
      createdAt,
      expiresAt: exportExpiresAt(createdAt),
    });
    expect(deleteDurableExportArtifact(id)).toBe(true);
    expect(readDurableExportArtifact(id)).toBeNull();
  });
});
