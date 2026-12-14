import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  asCmsPublicPayload,
  cmsContentKey,
  cmsPublicDocumentTitle,
  isCmsStagingLive,
  parseCmsContentKey,
  renderCmsPublicHtml,
  type CmsPublicLocale,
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
    const payload = asCmsPublicPayload(row.payload);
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
    const payload = asCmsPublicPayload(row.payload);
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
}
