/**
 * Durable Control Center export artifact bodies (FINAL / ENT-04 residual).
 *
 * Reuses the same object-storage root as vault uploads (`STORAGE_LOCAL_DIR` /
 * `StorageAdapter` local mode) under `control-center/exports/`. Bodies are
 * AES-256-GCM encrypted before write (same `encryptBytes` as KX-10 vault).
 *
 * - No warehouse / search cluster.
 * - No new scheduler or microservice.
 * - `STORAGE_MODE=s3` stays NEEDS_HUMAN (UnconfiguredStorageAdapter); durable
 *   disk backend activates only for local mode so sync helpers stay sync.
 * - Process Map remains an L1 cache; disk is the cross-restart SoT for bodies.
 *
 * #222 (ENT-03/04) keeps request metadata in Postgres and will rebase onto
 * this storage for artifact bodies after merge.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { cfg } from '../common/config';
import { decryptBytes, encryptBytes } from '../common/crypto';
import type { ExportArtifact } from './control-center-export-ttl';

export const CONTROL_CENTER_EXPORT_STORAGE_PREFIX = 'control-center/exports';

export type DurableExportMeta = {
  id: string;
  scope: string;
  actor: string;
  filename: string;
  contentType: string;
  rows: number;
  byteLength: number;
  sizeClass: ExportArtifact['sizeClass'];
  truncated: boolean;
  markets: string[];
  createdAt: string;
  expiresAt: string;
  /** Relative key under STORAGE_LOCAL_DIR (object-store shape). */
  storageKey: string;
};

export function exportArtifactStorageKey(id: string): string {
  // id is cxe_* base64url — safe path segment
  if (!/^cxe_[A-Za-z0-9_-]+$/.test(id)) throw new Error('invalid export artifact id');
  return `${CONTROL_CENTER_EXPORT_STORAGE_PREFIX}/${id}`;
}

function storageRoot(): string {
  return resolve(cfg().storageLocalDir);
}

function resolveUnderRoot(key: string): string {
  const root = storageRoot();
  const p = resolve(root, key);
  if (!p.startsWith(root + sep) && p !== root) throw new Error('invalid storage key');
  return p;
}

/** True when durable local object storage is available (not the S3 placeholder). */
export function durableExportStorageEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.STORAGE_MODE ?? 'local') !== 's3';
}

function metaPath(id: string): string {
  return resolveUnderRoot(`${exportArtifactStorageKey(id)}.meta.json`);
}

function bodyPath(id: string): string {
  return resolveUnderRoot(`${exportArtifactStorageKey(id)}.body`);
}

export function writeDurableExportArtifact(art: ExportArtifact): DurableExportMeta {
  if (!durableExportStorageEnabled()) {
    return {
      id: art.id,
      scope: art.scope,
      actor: art.actor,
      filename: art.filename,
      contentType: art.contentType,
      rows: art.rows,
      byteLength: art.byteLength,
      sizeClass: art.sizeClass,
      truncated: art.truncated,
      markets: [...art.markets],
      createdAt: art.createdAt.toISOString(),
      expiresAt: art.expiresAt.toISOString(),
      storageKey: exportArtifactStorageKey(art.id),
    };
  }
  const storageKey = exportArtifactStorageKey(art.id);
  const meta: DurableExportMeta = {
    id: art.id,
    scope: art.scope,
    actor: art.actor,
    filename: art.filename,
    contentType: art.contentType,
    rows: art.rows,
    byteLength: art.byteLength,
    sizeClass: art.sizeClass,
    truncated: art.truncated,
    markets: [...art.markets],
    createdAt: art.createdAt.toISOString(),
    expiresAt: art.expiresAt.toISOString(),
    storageKey,
  };
  const mPath = metaPath(art.id);
  const bPath = bodyPath(art.id);
  mkdirSync(resolve(mPath, '..'), { recursive: true });
  writeFileSync(bPath, encryptBytes(Buffer.from(art.body, 'utf8')));
  writeFileSync(mPath, JSON.stringify(meta), 'utf8');
  return meta;
}

export function readDurableExportArtifact(id: string): ExportArtifact | null {
  if (!durableExportStorageEnabled()) return null;
  if (!/^cxe_[A-Za-z0-9_-]+$/.test(id)) return null;
  const mPath = metaPath(id);
  const bPath = bodyPath(id);
  if (!existsSync(mPath) || !existsSync(bPath)) return null;
  let meta: DurableExportMeta;
  try {
    meta = JSON.parse(readFileSync(mPath, 'utf8')) as DurableExportMeta;
  } catch {
    return null;
  }
  if (meta?.id !== id || typeof meta.expiresAt !== 'string') return null;
  let body: string;
  try {
    body = decryptBytes(readFileSync(bPath)).toString('utf8');
  } catch {
    return null;
  }
  return {
    id: meta.id,
    scope: meta.scope,
    actor: meta.actor,
    filename: meta.filename,
    contentType: meta.contentType,
    body,
    rows: meta.rows,
    byteLength: meta.byteLength,
    sizeClass: meta.sizeClass,
    truncated: !!meta.truncated,
    markets: Array.isArray(meta.markets) ? [...meta.markets] : [],
    createdAt: new Date(meta.createdAt),
    expiresAt: new Date(meta.expiresAt),
  };
}

export function deleteDurableExportArtifact(id: string): boolean {
  if (!durableExportStorageEnabled()) return false;
  if (!/^cxe_[A-Za-z0-9_-]+$/.test(id)) return false;
  let removed = false;
  for (const p of [metaPath(id), bodyPath(id)]) {
    if (existsSync(p)) {
      rmSync(p, { force: true });
      removed = true;
    }
  }
  return removed;
}

/** Drop every durable artifact whose meta.actor matches (offboard / seat revoke). */
export function deleteDurableExportArtifactsForActor(actor: string): number {
  if (!durableExportStorageEnabled() || !actor) return 0;
  const dir = resolveUnderRoot(CONTROL_CENTER_EXPORT_STORAGE_PREFIX);
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.meta.json')) continue;
    const id = name.replace(/\.meta\.json$/, '');
    try {
      const meta = JSON.parse(readFileSync(join(dir, name), 'utf8')) as DurableExportMeta;
      if (meta.actor === actor) {
        if (deleteDurableExportArtifact(id)) n += 1;
      }
    } catch {
      /* ignore corrupt meta */
    }
  }
  return n;
}

/** Test helper — wipe durable export prefix under STORAGE_LOCAL_DIR. */
export function clearDurableExportArtifactsForTests(): void {
  if (!durableExportStorageEnabled()) return;
  const dir = resolveUnderRoot(CONTROL_CENTER_EXPORT_STORAGE_PREFIX);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
