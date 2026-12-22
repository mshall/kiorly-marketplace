import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ZoneReads } from '@kiorly/platform/prisma/zone-reads';

/** Read port of the tables this module owns (GrowthCampaign, GrowthCampaignApproval, GrowthProviderProspect, GrowthRevenueFact, GrowthVisitorConsent, CorporateLead, SponsoredPromotionProjection, SeoQualityReport, GrowthConfigVersion, MarketOnboardingPlan, CustomerSuccessAccount, RewardLedgerEntry): shared code reads them through ZoneReads, never through Prisma (boundary rule R4). Read-only view of the owner's own delegate. */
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
    this.reads.provide('GrowthConfigVersion', this.prisma.growthConfigVersion);
    this.reads.provide('MarketOnboardingPlan', this.prisma.marketOnboardingPlan);
    this.reads.provide('CustomerSuccessAccount', this.prisma.customerSuccessAccount);
    this.reads.provide('RewardLedgerEntry', this.prisma.rewardLedgerEntry);
    this.reads.provide('RefundDestinationChoice', this.prisma.refundDestinationChoice);
  }
}
