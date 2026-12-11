import { Prisma } from '../generated/prisma/client';
import { WebhookEventStore } from '../webhooks/webhook-event-store';
import { PrismaService } from './prisma.service';

export class PrismaWebhookEventStore extends WebhookEventStore {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async seen(endToEndId: string): Promise<boolean> {
    return (await this.prisma.webhookEvent.count({ where: { endToEndId } })) > 0;
  }

  async remember(endToEndId: string, txid: string, payload: unknown): Promise<void> {
    await this.prisma.webhookEvent.upsert({
      where: { endToEndId },
      create: { endToEndId, txid, payload: payload as Prisma.InputJsonValue },
      update: {},
    });
  }
}
