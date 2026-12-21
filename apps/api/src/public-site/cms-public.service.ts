import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { damPublicDeliveryEligible, damResolvePublicDeliveryUrl } from '@kiorly/platform/ops/ops-public';
import {
  asCmsPublicPayload,
  cmsContentKey,
  cmsPublicDocumentTitle,
  isCmsStagingLive,
  parseCmsContentKey,
  renderCmsPublicHtml,
  type CmsPublicLocale,
  type CmsPublicPayload,
  type CmsStagingRow,
} from './cms-public-consumer';

/**
 * Public read of Control Center CmsPublishStaging for CDN / SEO verification.
 * Flag CONTROL_CENTER_CMS_PUBLISH_ENABLED gates *authoring*; published staging
 * rows are readable here without that flag so Test hosts can verify EN+AR HTML.
 */
@Injectable()
export class CmsPublicService {
  constructor(private readonly prisma: PrismaService) {}

  async getByParts(input: {
    surface: string;
    type: string;
    market: string;
    slug: string;
    locale: string;
  }): Promise<CmsStagingRow | null> {
    const locale = input.locale.toLowerCase();
    const market = input.market.toUpperCase();
    const surface = input.surface.toLowerCase();
    const type = input.type.toUpperCase();
    const slug = input.slug.toLowerCase();
    if (!parseCmsContentKey(cmsContentKey({ surface, type: type.toLowerCase(), market, slug, locale }))) {
      return null;
    }
    const contentKey = cmsContentKey({ surface, type: type.toLowerCase(), market, slug, locale });
    const row = await this.prisma.cmsPublishStaging.findUnique({ where: { contentKey } });
    if (!row || !isCmsStagingLive(row)) return null;
    return row as CmsStagingRow;
  }

  async getJson(input: {
    surface: string;
    type: string;
    market: string;
    slug: string;
    locale: string;
  }) {
    const row = await this.getByParts(input);
    if (!row) return null;
    const payload = await this.withPublicDamImages(asCmsPublicPayload(row.payload), row.locale === 'ar' ? 'ar' : 'en');
    return {
      contract: 'kiorly.cms-public.v1',
      contentKey: row.contentKey,
      documentId: row.documentId,
      version: row.version,
      locale: row.locale,
      surface: row.surface,
      type: row.type,
      market: row.market,
      slug: row.slug,
      title: cmsPublicDocumentTitle(payload),
      payload,
      checksum: row.checksum,
      publishedAt: row.publishedAt instanceof Date ? row.publishedAt.toISOString() : String(row.publishedAt),
      expiresAt: row.expiresAt
        ? row.expiresAt instanceof Date
          ? row.expiresAt.toISOString()
          : String(row.expiresAt)
        : null,
      verifiedAt: row.verifiedAt
        ? row.verifiedAt instanceof Date
          ? row.verifiedAt.toISOString()
          : String(row.verifiedAt)
        : null,
    };
  }

  async getHtml(input: {
    surface: string;
    type: string;
    market: string;
    slug: string;
    locale: string;
  }): Promise<string | null> {
    const row = await this.getByParts(input);
    if (!row) return null;
    const locale = (row.locale === 'ar' ? 'ar' : 'en') as CmsPublicLocale;
    const payload = await this.withPublicDamImages(asCmsPublicPayload(row.payload), locale);
    return renderCmsPublicHtml({
      locale,
      market: row.market,
      type: row.type,
      slug: row.slug,
      payload,
      publishedAt: row.publishedAt instanceof Date ? row.publishedAt.toISOString() : String(row.publishedAt),
      version: row.version,
    });
  }

  /** Both locales for a slug when present (EN+AR verification). */
  async getPair(input: { surface: string; type: string; market: string; slug: string }) {
    const [en, ar] = await Promise.all([
      this.getJson({ ...input, locale: 'en' }),
      this.getJson({ ...input, locale: 'ar' }),
    ]);
    return {
      contract: 'kiorly.cms-public-pair.v1',
      surface: input.surface,
      type: input.type,
      market: input.market.toUpperCase(),
      slug: input.slug,
      locales: { en, ar },
      complete: !!(en && ar),
    };
  }

  /** Attach version-aware public src + DAM alt text for CLEAN ACTIVE marketing assets only. */
  private async withPublicDamImages(payload: CmsPublicPayload, locale: CmsPublicLocale): Promise<CmsPublicPayload> {
    if (!Array.isArray(payload.blocks) || !payload.blocks.length) return payload;
    const ids = [...new Set(payload.blocks.flatMap((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
      const props = ((raw as { props?: Record<string, unknown> }).props ?? {}) as Record<string, unknown>;
      return typeof props.assetId === 'string' && props.assetId ? [props.assetId] : [];
    }))];
    if (!ids.length) return payload;
    const rows = await this.prisma.cmsDamAsset.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, scanStatus: true, status: true, currentVersion: true, altTextEn: true, altTextAr: true,
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const blocks = payload.blocks.map((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
      const block = raw as { type?: unknown; props?: Record<string, unknown> };
      if (String(block.type ?? '') !== 'image') return raw;
      const props = { ...(block.props ?? {}) };
      const assetId = typeof props.assetId === 'string' ? props.assetId : '';
      const asset = assetId ? byId.get(assetId) : undefined;
      if (!asset || !damPublicDeliveryEligible({ scanStatus: asset.scanStatus, status: asset.status })) {
        delete props.src;
        return { ...block, props };
      }
      const url = damResolvePublicDeliveryUrl({
        scanStatus: asset.scanStatus,
        status: asset.status,
        assetId: asset.id,
        version: asset.currentVersion,
      });
      if (url) props.src = url;
      const damAlt = locale === 'ar' ? (asset.altTextAr || asset.altTextEn) : (asset.altTextEn || asset.altTextAr);
      if (damAlt && props.alt == null) props.alt = damAlt;
      return { ...block, props };
    });
    return { ...payload, blocks };
  }
}
