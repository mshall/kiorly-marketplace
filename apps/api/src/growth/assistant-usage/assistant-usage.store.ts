import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ASSISTANT_USAGE_STORE, type AssistantUsageRow, type AssistantUsageStore } from '../../ai-gateway/assistant/assistant-usage-public';

/**
 * MARKETPLACE owner of AssistantUsageDaily (AH-C2 V22.5 CP-16a). The daily token and cost counter and the market breaker flag of the WhatsApp assistant:
 * every read and write of the table is here, so the shared assistant code holds no delegate for it. No PHI, no subject, no phone number: counters per market day.
 */
@Injectable()
export class AssistantUsageOwnerStore implements AssistantUsageStore {
  constructor(private readonly prisma: PrismaService) {}

  async find(day: Date, market: string): Promise<AssistantUsageRow | null> {
    return this.prisma.assistantUsageDaily.findUnique({ where: { day_market: { day, market } } });
  }

  async recent(market: string, take: number): Promise<AssistantUsageRow[]> {
    return this.prisma.assistantUsageDaily.findMany({ where: { market }, orderBy: { day: 'desc' }, take });
  }

  async add(o: { day: Date; market: string; tokens: number; costMinor: number; newConversation: boolean }): Promise<AssistantUsageRow> {
    return this.prisma.assistantUsageDaily.upsert({
      where: { day_market: { day: o.day, market: o.market } },
      create: { day: o.day, market: o.market, tokens: o.tokens, costMinor: o.costMinor, conversations: o.newConversation ? 1 : 0 },
      update: { tokens: { increment: o.tokens }, costMinor: { increment: o.costMinor }, ...(o.newConversation ? { conversations: { increment: 1 } } : {}) },
    });
  }

  async setBreaker(day: Date, market: string, tripped: boolean): Promise<void> {
    await this.prisma.assistantUsageDaily.updateMany({ where: { day, market }, data: { breakerTripped: tripped } });
  }
}

export const ASSISTANT_USAGE_STORE_PROVIDER = { provide: ASSISTANT_USAGE_STORE, useExisting: AssistantUsageOwnerStore };
