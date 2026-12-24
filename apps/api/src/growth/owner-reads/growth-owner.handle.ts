import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { GrowthOwnerPort, GrowthOwnerSlugRow, GrowthOwnerSlugSnapshot, GrowthOwnerSlugSnapshotInput, GrowthOwnerWidgetPolicyAnswer, GrowthOwnerWidgetPolicyInput } from '@kiorly/platform/common/ports/growth-owner.port';
import { growthError } from '../growth-errors';
import { GrowthConfigService } from '../config/growth-config.service';
import { GROWTH_DEFAULT_PAYLOADS } from '../config/growth-defaults';
import { SLUG_ENTITY_TYPES, SLUG_PATTERN } from '../slugs/slug';

export const OWNER_SLUG_LIMIT = { default: 200, max: 500 } as const;
const MARKET = /^[A-Z]{2}$/;
const enc = (ms: number, id: string) => Buffer.from(`${ms}.${id}`, 'utf8').toString('base64url');
function dec(cursor: string): { ms: number; id: string } {
  const raw = Buffer.from(cursor, 'base64url').toString('utf8'); const i = raw.indexOf('.');
  const ms = Number(raw.slice(0, i)); const id = raw.slice(i + 1);
  if (i < 1 || !Number.isInteger(ms) || ms < 0 || !id) throw growthError('GROWTH_INVALID_REQUEST', 'Malformed cursor');
  return { ms, id };
}

/**
 * The MARKETPLACE side of SVC.growthOwner (contracts `growth.slug-projection.v1` and `growth.widget-policy.v1`, @kiorly/contracts 2.1.0; V21 P2 wave 1). The marketplace owns the
 * SEO slugs and the versioned growth config; the provider reads them through these two read methods over the signed port instead of through the tables. Reads only, public data
 * only (slugs, opaque entity ids, widget policy numbers); the input is validated, nothing is written, and an owner error reaches the caller as a typed error (fail closed).
 */
@Injectable()
export class GrowthOwnerHandle implements GrowthOwnerPort {
  constructor(private readonly prisma: PrismaService, private readonly config: GrowthConfigService) {}

  /** Cursor snapshot ordered by (updatedAt, id): a renamed slug moves to the end, so a consumer that stores `nextCursor` sees every change. `version` is the epoch ms of the row's last update. */
  async slugSnapshot(input: GrowthOwnerSlugSnapshotInput = {}): Promise<GrowthOwnerSlugSnapshot> {
    const i = input ?? {};
    if (i.market !== undefined && !MARKET.test(i.market)) throw growthError('GROWTH_INVALID_REQUEST', 'Malformed market');
    if (i.entityType !== undefined && !(SLUG_ENTITY_TYPES as readonly string[]).includes(i.entityType)) throw growthError('GROWTH_INVALID_REQUEST', 'Unknown entityType');
    if (i.slug !== undefined && !SLUG_PATTERN.test(i.slug)) throw growthError('GROWTH_INVALID_REQUEST', 'Malformed slug');
    if (i.limit !== undefined && (!Number.isInteger(i.limit) || i.limit < 1 || i.limit > OWNER_SLUG_LIMIT.max)) throw growthError('GROWTH_INVALID_REQUEST', 'Malformed limit');
    const limit = i.limit ?? OWNER_SLUG_LIMIT.default;
    const filter = { ...(i.market ? { market: i.market } : {}), ...(i.entityType ? { entityType: i.entityType } : {}), ...(i.slug ? { slug: i.slug } : {}) };
    let after: object = {};
    if (i.after !== undefined) {
      if (typeof i.after !== 'string' || i.after.length > 200) throw growthError('GROWTH_INVALID_REQUEST', 'Malformed cursor');
      const c = dec(i.after); const at = new Date(c.ms);
      after = { OR: [{ updatedAt: { gt: at } }, { updatedAt: at, id: { gt: c.id } }] };
    }
    const rows = await this.prisma.growthSlug.findMany({ where: { ...filter, ...after }, orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], take: limit + 1, select: { id: true, market: true, entityType: true, entityId: true, slug: true, updatedAt: true } });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const items: GrowthOwnerSlugRow[] = page.map((r) => ({ market: r.market, entityType: r.entityType, slug: r.slug, entityId: r.entityId, version: Math.max(1, r.updatedAt.getTime()) }));
    return { items, nextCursor: rows.length > limit && last ? enc(last.updatedAt.getTime(), last.id) : null, asOf: new Date().toISOString() };
  }

  /** The ACTIVE WIDGET_POLICY (market scope first, then global). `null` when only the proposed default is in force: the caller then uses its in-process default (same numbers, asserted by widget-policy-contract.unit.spec). */
  async widgetPolicy(input: GrowthOwnerWidgetPolicyInput = {}): Promise<GrowthOwnerWidgetPolicyAnswer | null> {
    const i = input ?? {};
    if (i.market !== undefined && !MARKET.test(i.market)) throw growthError('GROWTH_INVALID_REQUEST', 'Malformed market');
    const r = await this.config.resolve('WIDGET_POLICY', { market: i.market });
    if (r.source === 'PROPOSED_DEFAULT' || !r.effectiveFrom) return null;
    const scope = r.scope === 'MARKET' ? 'MARKET' : 'GLOBAL';
    return { version: r.version, publishedAt: new Date(r.effectiveFrom).toISOString(), scope, scopeId: scope === 'MARKET' ? r.scopeId : '', versionId: r.versionId, policy: { ...(GROWTH_DEFAULT_PAYLOADS.WIDGET_POLICY as Record<string, unknown>), ...(r.payload as Record<string, unknown>) } };
  }
}
