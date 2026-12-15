/**
 * R10-09 CMS Digital Asset Management service.
 * Flag-gated by CONTROL_CENTER_CMS_PUBLISH_ENABLED. Surface ABAC via CMS-10;
 * R11-02 assignment-preserving product × market resource ABAC on every path.
 * Residual: production malware scanner (R11-03); CDN/hosted public asset URLs (R10-10).
 */
import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/auth';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors';
import { newId } from '../common/ids';
import { MockMalwareScanner, type MalwareScanner } from '../onboarding-import/onboarding-import-public';
import { PrismaService } from '../prisma/prisma.service';
import { assertControlCenterCapability } from './control-center-enablement-guard';
import {
  cmsCapabilities,
  cmsPublishDenial,
  collectDamAssetIdsFromBlocks,
  type CmsCapabilities,
} from './control-center-cms-publish';
import {
  assertDamMarket,
  assertDamProduct,
  CMS_DAM_MALWARE_RESIDUAL,
  CMS_DAM_MAX_BYTES,
  CMS_DAM_ALLOWED_MIME,
  damObjectKey,
  decodeStrictBase64,
  extForMime,
  normalizeDamFolder,
  normalizeDamTags,
  validateDamUploadBytes,
} from './control-center-cms-dam';
import {
  assertDamResourceAccess,
  damAssetScopeWhere,
  damScopeFor,
  resolveDamMarkets,
  resolveDamProducts,
} from './control-center-cms-dam-scope';
import { deleteCmsDamObject, getCmsDamObject, putCmsDamObject } from './control-center-cms-dam-storage';

type DamRow = {
  id: string; product: string; market: string; folder: string; filename: string; mimeType: string;
  byteSize: number; sha256: string; storageKey: string; status: string; currentVersion: number;
  ownerSub: string; altTextEn: string | null; altTextAr: string | null; title: string | null;
  tags: string[]; createdAt: Date; updatedAt: Date; archivedAt: Date | null;
};

@Injectable()
export class ControlCenterCmsDamService {
  private scanner: MalwareScanner = new MockMalwareScanner();

  constructor(private readonly prisma: PrismaService) {}

  /** Test seam for malware scanner (default MockMalwareScanner). */
  setMalwareScannerForTests(scanner: MalwareScanner) {
    this.scanner = scanner;
  }

  private assertEnabled() {
    const d = cmsPublishDenial();
    if (d) throw forbidden(d.code, d.message, { key: d.key, scope: d.scope });
  }

  private caps(u: AuthUser, need: keyof CmsCapabilities): CmsCapabilities {
    const c = cmsCapabilities(u.roles ?? []);
    if (!c[need]) throw forbidden('FORBIDDEN_ROLE', 'Insufficient role for this CMS DAM action', { capability: need });
    return c;
  }

  /** R11-02: surface role gate + assignment-preserving product × market ABAC. */
  private assertAssetAccess(
    u: AuthUser,
    asset: { product: string; market: string; id?: string },
    need: keyof CmsCapabilities,
  ) {
    const product = assertDamProduct(asset.product);
    const market = assertDamMarket(asset.market);
    const decision = assertDamResourceAccess({
      principal: u,
      product,
      market,
      resourceId: asset.id,
      need,
    });
    if (!decision.ok) {
      throw forbidden(
        decision.reason === 'FORBIDDEN_SURFACE' || decision.reason === 'FORBIDDEN_ROLE'
          ? decision.reason
          : 'FORBIDDEN_SCOPE',
        decision.detail,
        { product, market, reason: decision.reason, capability: need },
      );
    }
    return { product, market, decision };
  }

  private audit(u: AuthUser, action: string, resourceId: string, metadata: Record<string, unknown>) {
    return this.prisma.auditLog.create({
      data: { actor: u.sub, action: `cms.dam.${action}`, resource: 'CmsDamAsset', resourceId, metadata: metadata as object },
    }).catch(() => undefined);
  }

  private view(a: DamRow) {
    return {
      id: a.id,
      product: a.product,
      market: a.market,
      folder: a.folder,
      filename: a.filename,
      mimeType: a.mimeType,
      byteSize: a.byteSize,
      sha256: a.sha256,
      status: a.status,
      currentVersion: a.currentVersion,
      ownerSub: a.ownerSub,
      altText: { en: a.altTextEn, ar: a.altTextAr },
      title: a.title,
      tags: a.tags,
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
      archivedAt: a.archivedAt?.toISOString() ?? null,
      // No public CDN URL invented (R10-10). Ops fetch via authenticated download.
      downloadPath: `/admin/internal/control-center/cms/dam/assets/${a.id}/content`,
    };
  }

  catalogue(u: AuthUser) {
    this.assertEnabled();
    this.caps(u, 'read');
    const scope = damScopeFor(u, { need: 'read' });
    return {
      contract: 'kiorly.cms-dam.v1',
      enabled: true,
      products: scope.products,
      allowedMarkets: scope.markets,
      allowedMime: CMS_DAM_ALLOWED_MIME,
      maxBytes: CMS_DAM_MAX_BYTES,
      malware: { adapter: 'MockMalwareScanner', residual: CMS_DAM_MALWARE_RESIDUAL },
      abac: {
        mode: 'assignment-preserving',
        note: 'R11-02 product × market resource ABAC (control-center-cms-dam-scope); CMS-10 surface roles remain coarse gates.',
      },
      note: 'Public marketing assets only — clinical attachments refused. No CDN/public URL minting (R10-10).',
    };
  }

  async list(u: AuthUser, q: Record<string, string>) {
    this.assertEnabled();
    this.caps(u, 'read');
    const scope = damScopeFor(u, { need: 'read' });
    if (q.product) {
      try {
        assertDamProduct(q.product);
      } catch (e) {
        const err = e as { code?: string; message?: string };
        throw badRequest(err.code ?? 'INVALID_PRODUCT', err.message ?? 'invalid product');
      }
    }
    if (q.market) {
      try {
        assertDamMarket(q.market);
      } catch (e) {
        const err = e as { code?: string; message?: string };
        throw badRequest(err.code ?? 'INVALID_MARKET', err.message ?? 'invalid market');
      }
    }
    const products = resolveDamProducts({ principal: u, need: 'read', requestedProduct: q.product });
    if (!products.length || !scope.tuples.length) return { items: [], total: 0, markets: scope.markets, products: [] };

    const markets = resolveDamMarkets({
      principal: u,
      need: 'read',
      product: products.length === 1 ? products[0] : undefined,
      requestedMarket: q.market,
    });
    // Explicit out-of-scope market/product filter ⇒ empty (never unrestricted).
    if (!markets.length) return { items: [], total: 0, markets: scope.markets, products };

    const folder = q.folder != null ? normalizeDamFolder(q.folder) : null;
    if (folder && !folder.ok) throw badRequest('FOLDER_INVALID', folder.issues[0]!.message);

    const status = q.status === 'ARCHIVED' ? 'ARCHIVED' : q.status === 'ALL' ? undefined : 'ACTIVE';
    const tag = q.tag ? String(q.tag).trim().toLowerCase() : undefined;
    const search = q.q ? String(q.q).trim().slice(0, 80) : undefined;
    const take = Math.min(Math.max(Number(q.limit) || 50, 1), 100);
    const skip = Math.max(Number(q.offset) || 0, 0);

    const scopeWhere = damAssetScopeWhere(scope, {
      product: products.length === 1 ? products[0] : undefined,
      markets,
    });
    const and: Record<string, unknown>[] = [scopeWhere];
    if (products.length > 1) and.push({ product: { in: products } });
    if (folder?.ok && folder.folder !== '/') and.push({ folder: folder.folder });
    if (status) and.push({ status });
    if (tag) and.push({ tags: { has: tag } });
    if (search) {
      and.push({
        OR: [
          { filename: { contains: search, mode: 'insensitive' } },
          { title: { contains: search, mode: 'insensitive' } },
          { altTextEn: { contains: search, mode: 'insensitive' } },
          { altTextAr: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    const where = { AND: and };

    const [items, total] = await Promise.all([
      this.prisma.cmsDamAsset.findMany({ where, orderBy: { updatedAt: 'desc' }, take, skip }) as Promise<DamRow[]>,
      this.prisma.cmsDamAsset.count({ where }),
    ]);
    return { items: items.map((a) => this.view(a)), total, limit: take, offset: skip, markets, products };
  }

  async get(u: AuthUser, id: string) {
    this.assertEnabled();
    this.caps(u, 'read');
    const asset = await this.prisma.cmsDamAsset.findUnique({ where: { id } }) as DamRow | null;
    if (!asset) throw notFound('DAM_ASSET_NOT_FOUND', 'asset not found');
    this.assertAssetAccess(u, asset, 'read');
    const versions = await this.prisma.cmsDamAssetVersion.findMany({
      where: { assetId: id },
      orderBy: { version: 'desc' },
      take: 50,
    });
    return {
      asset: this.view(asset),
      versions: versions.map((v) => ({
        id: v.id,
        version: v.version,
        mimeType: v.mimeType,
        byteSize: v.byteSize,
        sha256: v.sha256,
        uploadedBy: v.uploadedBy,
        createdAt: v.createdAt.toISOString(),
        note: v.note,
      })),
    };
  }

  async upload(u: AuthUser, body: Record<string, unknown>) {
    this.assertEnabled();
    this.caps(u, 'write');
    assertControlCenterCapability('adminWrites');
    const product = assertDamProduct(body.product);
    const market = assertDamMarket(body.market ?? 'EG');
    this.assertAssetAccess(u, { product, market }, 'write');
    const folderN = normalizeDamFolder(body.folder ?? '/');
    if (!folderN.ok) throw badRequest('FOLDER_INVALID', folderN.issues[0]!.message, { issues: folderN.issues });
    const tagsN = normalizeDamTags(body.tags);
    if (!tagsN.ok) throw badRequest('TAGS_INVALID', tagsN.issues[0]!.message, { issues: tagsN.issues });

    const decoded = decodeStrictBase64(String(body.contentBase64 ?? ''));
    if (!decoded.ok) throw badRequest(decoded.code, decoded.message);

    const validated = validateDamUploadBytes({
      filename: body.filename,
      declaredMime: body.mimeType,
      bytes: decoded.bytes,
      clinicalAttachment: body.clinicalAttachment,
    });
    if (!validated.ok) {
      throw unprocessable('CMS_DAM_INVALID', 'DAM upload failed validation', { issues: validated.issues });
    }

    const scan = await this.scanner.scan(decoded.bytes);
    if (!scan.clean) {
      throw unprocessable('CMS_DAM_MALWARE', 'upload refused by malware scanner', {
        signature: scan.signature ?? 'unknown',
        residual: CMS_DAM_MALWARE_RESIDUAL,
      });
    }

    const assetId = newId('cmsa');
    const version = 1;
    const storageKey = damObjectKey({
      product,
      market,
      assetId,
      version,
      ext: extForMime(validated.mimeType!),
    });
    await putCmsDamObject(storageKey, decoded.bytes, validated.mimeType);

    const altEn = typeof body.altTextEn === 'string' ? body.altTextEn.trim().slice(0, 180) : null;
    const altAr = typeof body.altTextAr === 'string' ? body.altTextAr.trim().slice(0, 180) : null;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 160) : null;

    const asset = await this.prisma.$transaction(async (tx) => {
      const a = await tx.cmsDamAsset.create({
        data: {
          id: assetId,
          product,
          market,
          folder: folderN.folder,
          filename: validated.filename!,
          mimeType: validated.mimeType!,
          byteSize: validated.byteSize!,
          sha256: validated.sha256!,
          storageKey,
          status: 'ACTIVE',
          currentVersion: 1,
          ownerSub: u.sub,
          altTextEn: altEn || null,
          altTextAr: altAr || null,
          title: title || null,
          tags: tagsN.tags,
        },
      });
      await tx.cmsDamAssetVersion.create({
        data: {
          id: newId('cmsav'),
          assetId,
          version: 1,
          mimeType: validated.mimeType!,
          byteSize: validated.byteSize!,
          sha256: validated.sha256!,
          storageKey,
          uploadedBy: u.sub,
          note: typeof body.note === 'string' ? body.note.trim().slice(0, 500) || null : null,
        },
      });
      return a;
    });

    await this.audit(u, 'upload', assetId, {
      product, market, folder: folderN.folder, mimeType: validated.mimeType, byteSize: validated.byteSize, sha256: validated.sha256,
    });
    return { asset: this.view(asset as DamRow) };
  }

  async uploadNewVersion(u: AuthUser, id: string, body: Record<string, unknown>) {
    this.assertEnabled();
    this.caps(u, 'write');
    assertControlCenterCapability('adminWrites');
    const asset = await this.prisma.cmsDamAsset.findUnique({ where: { id } }) as DamRow | null;
    if (!asset) throw notFound('DAM_ASSET_NOT_FOUND', 'asset not found');
    this.assertAssetAccess(u, asset, 'write');
    if (asset.status === 'ARCHIVED') throw conflict('DAM_ARCHIVED', 'archived assets cannot receive new versions; restore first');

    const decoded = decodeStrictBase64(String(body.contentBase64 ?? ''));
    if (!decoded.ok) throw badRequest(decoded.code, decoded.message);
    const validated = validateDamUploadBytes({
      filename: body.filename ?? asset.filename,
      declaredMime: body.mimeType ?? asset.mimeType,
      bytes: decoded.bytes,
      clinicalAttachment: body.clinicalAttachment,
    });
    if (!validated.ok) throw unprocessable('CMS_DAM_INVALID', 'DAM upload failed validation', { issues: validated.issues });
    const scan = await this.scanner.scan(decoded.bytes);
    if (!scan.clean) {
      throw unprocessable('CMS_DAM_MALWARE', 'upload refused by malware scanner', {
        signature: scan.signature ?? 'unknown',
        residual: CMS_DAM_MALWARE_RESIDUAL,
      });
    }

    const nextVersion = asset.currentVersion + 1;
    const storageKey = damObjectKey({
      product: asset.product,
      market: asset.market,
      assetId: id,
      version: nextVersion,
      ext: extForMime(validated.mimeType!),
    });
    await putCmsDamObject(storageKey, decoded.bytes, validated.mimeType);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.cmsDamAssetVersion.create({
        data: {
          id: newId('cmsav'),
          assetId: id,
          version: nextVersion,
          mimeType: validated.mimeType!,
          byteSize: validated.byteSize!,
          sha256: validated.sha256!,
          storageKey,
          uploadedBy: u.sub,
          note: typeof body.note === 'string' ? body.note.trim().slice(0, 500) || null : null,
        },
      });
      return tx.cmsDamAsset.update({
        where: { id },
        data: {
          currentVersion: nextVersion,
          mimeType: validated.mimeType!,
          byteSize: validated.byteSize!,
          sha256: validated.sha256!,
          storageKey,
          filename: validated.filename ?? asset.filename,
        },
      });
    });
    await this.audit(u, 'version', id, { version: nextVersion, sha256: validated.sha256 });
    return { asset: this.view(updated as DamRow) };
  }

  async patchMeta(u: AuthUser, id: string, body: Record<string, unknown>) {
    this.assertEnabled();
    this.caps(u, 'write');
    assertControlCenterCapability('adminWrites');
    const asset = await this.prisma.cmsDamAsset.findUnique({ where: { id } }) as DamRow | null;
    if (!asset) throw notFound('DAM_ASSET_NOT_FOUND', 'asset not found');
    this.assertAssetAccess(u, asset, 'write');

    const data: Record<string, unknown> = {};
    if (body.folder != null) {
      const f = normalizeDamFolder(body.folder);
      if (!f.ok) throw badRequest('FOLDER_INVALID', f.issues[0]!.message);
      data.folder = f.folder;
    }
    if (body.tags != null) {
      const t = normalizeDamTags(body.tags);
      if (!t.ok) throw badRequest('TAGS_INVALID', t.issues[0]!.message);
      data.tags = t.tags;
    }
    if (body.altTextEn !== undefined) data.altTextEn = typeof body.altTextEn === 'string' ? body.altTextEn.trim().slice(0, 180) || null : null;
    if (body.altTextAr !== undefined) data.altTextAr = typeof body.altTextAr === 'string' ? body.altTextAr.trim().slice(0, 180) || null : null;
    if (body.title !== undefined) data.title = typeof body.title === 'string' ? body.title.trim().slice(0, 160) || null : null;

    const updated = await this.prisma.cmsDamAsset.update({ where: { id }, data });
    await this.audit(u, 'patch', id, { fields: Object.keys(data) });
    return { asset: this.view(updated as DamRow) };
  }

  async archive(u: AuthUser, id: string) {
    this.assertEnabled();
    this.caps(u, 'write');
    assertControlCenterCapability('adminWrites');
    const asset = await this.prisma.cmsDamAsset.findUnique({ where: { id } }) as DamRow | null;
    if (!asset) throw notFound('DAM_ASSET_NOT_FOUND', 'asset not found');
    this.assertAssetAccess(u, asset, 'write');
    if (asset.status === 'ARCHIVED') return { asset: this.view(asset) };
    const updated = await this.prisma.cmsDamAsset.update({
      where: { id },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
    });
    await this.audit(u, 'archive', id, {});
    return { asset: this.view(updated as DamRow) };
  }

  async restoreArchive(u: AuthUser, id: string) {
    this.assertEnabled();
    this.caps(u, 'write');
    assertControlCenterCapability('adminWrites');
    const asset = await this.prisma.cmsDamAsset.findUnique({ where: { id } }) as DamRow | null;
    if (!asset) throw notFound('DAM_ASSET_NOT_FOUND', 'asset not found');
    this.assertAssetAccess(u, asset, 'write');
    const updated = await this.prisma.cmsDamAsset.update({
      where: { id },
      data: { status: 'ACTIVE', archivedAt: null },
    });
    await this.audit(u, 'restore', id, {});
    return { asset: this.view(updated as DamRow) };
  }

  /** Safe delete: refuse when page-builder blocks or staging payloads reference the asset. */
  async remove(u: AuthUser, id: string) {
    this.assertEnabled();
    this.caps(u, 'approve');
    assertControlCenterCapability('adminWrites');
    const asset = await this.prisma.cmsDamAsset.findUnique({ where: { id } }) as DamRow | null;
    if (!asset) throw notFound('DAM_ASSET_NOT_FOUND', 'asset not found');
    this.assertAssetAccess(u, asset, 'approve');

    const refs = await this.findReferences(id);
    if (refs.length) {
      throw conflict('DAM_ASSET_IN_USE', 'asset is referenced by CMS content; archive instead of delete', { references: refs.slice(0, 20) });
    }

    const versions = await this.prisma.cmsDamAssetVersion.findMany({ where: { assetId: id } });
    await this.prisma.$transaction([
      this.prisma.cmsDamAssetVersion.deleteMany({ where: { assetId: id } }),
      this.prisma.cmsDamAsset.delete({ where: { id } }),
    ]);
    for (const v of versions) {
      await deleteCmsDamObject(v.storageKey).catch(() => undefined);
    }
    await this.audit(u, 'delete', id, { versions: versions.length });
    return { ok: true, id };
  }

  async download(u: AuthUser, id: string) {
    this.assertEnabled();
    this.caps(u, 'read');
    const asset = await this.prisma.cmsDamAsset.findUnique({ where: { id } }) as DamRow | null;
    if (!asset) throw notFound('DAM_ASSET_NOT_FOUND', 'asset not found');
    this.assertAssetAccess(u, asset, 'read');
    const bytes = await getCmsDamObject(asset.storageKey);
    if (!bytes) throw notFound('DAM_BLOB_MISSING', 'asset bytes are missing from object storage');
    return {
      filename: asset.filename,
      mimeType: asset.mimeType,
      byteSize: bytes.length,
      sha256: asset.sha256,
      contentBase64: bytes.toString('base64'),
    };
  }

  private async findReferences(assetId: string): Promise<Array<{ kind: string; documentId?: string; version?: number }>> {
    const refs: Array<{ kind: string; documentId?: string; version?: number }> = [];
    const versions = await this.prisma.cmsContentVersion.findMany({
      where: { status: { not: 'SUPERSEDED' } },
      select: { documentId: true, version: true, payload: true },
      take: 5000,
    });
    for (const v of versions) {
      const payload = v.payload as { blocks?: unknown } | null;
      const ids = collectDamAssetIdsFromBlocks(payload?.blocks);
      if (ids.includes(assetId)) refs.push({ kind: 'CmsContentVersion', documentId: v.documentId, version: v.version });
    }
    const staging = await this.prisma.cmsPublishStaging.findMany({
      select: { documentId: true, version: true, payload: true },
      take: 5000,
    });
    for (const s of staging) {
      const payload = s.payload as { blocks?: unknown } | null;
      const ids = collectDamAssetIdsFromBlocks(payload?.blocks);
      if (ids.includes(assetId)) refs.push({ kind: 'CmsPublishStaging', documentId: s.documentId, version: s.version });
    }
    return refs;
  }
}
