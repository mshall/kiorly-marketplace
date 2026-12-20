import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ZoneReads } from '../prisma/zone-reads';

/** Read port of the tables this module owns (GrowthCampaign, GrowthCampaignApproval, GrowthProviderProspect, GrowthRevenueFact, GrowthVisitorConsent, CorporateLead, SponsoredPromotionProjection, SeoQualityReport): shared code reads them through ZoneReads, never through Prisma (boundary rule R4). Read-only view of the owner's own delegate. */
@Injectable()
export class GrowthZoneReads implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly reads: ZoneReads) {}
  onModuleInit(): void {
    this.reads.provide('GrowthCampaign', this.prisma.growthCampaign);
    this.reads.provide('GrowthCampaignApproval', this.prisma.growthCampaignApproval);
    this.reads.provide('GrowthProviderProspect', this.prisma.growthProviderProspect);
    this.reads.provide('GrowthRevenueFact', this.prisma.growthRevenueFact);
    this.reads.provide('GrowthVisitorConsent', this.prisma.growthVisitorConsent);
    this.reads.provide('CorporateLead', this.prisma.corporateLead);
    this.reads.provide('SponsoredPromotionProjection', this.prisma.sponsoredPromotionProjection);
    this.reads.provide('SeoQualityReport', this.prisma.seoQualityReport);
  }
}
