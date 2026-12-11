import { Body, Controller, HttpCode, Inject, Logger, Post, RawBodyRequest, Req, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { ChargesService } from '../charges/charges.service';
import { decimalStringToCents } from '../common/money';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { WebhookEventStore } from './webhook-event-store';
import { verifyWebhookSignature } from './webhook-signature';

const payload = z.object({
  pix: z.array(
    z.object({
      endToEndId: z.string().min(1),
      txid: z.string().optional(),
      valor: z.string(),
      horario: z.string(),
    }),
  ),
});

/** Receives "PIX received" notifications from the PSP (BACEN webhook format). */
@ApiExcludeController()
@Controller('v1/webhooks')
export class PixWebhookController {
  private readonly logger = new Logger(PixWebhookController.name);

  constructor(
    private readonly charges: ChargesService,
    private readonly events: WebhookEventStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('pix')
  @HttpCode(204)
  async receive(@Req() request: RawBodyRequest<Request>, @Body() body: unknown): Promise<void> {
    if (!request.rawBody || !verifyWebhookSignature(request.header('x-pix-signature'), request.rawBody, this.config.WEBHOOK_SECRET)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    const parsed = payload.safeParse(body);
    if (!parsed.success) {
      // Answer 2xx anyway: the PSP would retry a malformed payload forever.
      this.logger.error(`Ignoring malformed PIX webhook: ${parsed.error.message}`);
      return;
    }

    for (const pix of parsed.data.pix) {
      if (!pix.txid) continue; // PIX without txid = static QR / manual transfer: not ours to match
      if (await this.events.seen(pix.endToEndId)) continue; // PSPs deliver at-least-once
      const outcome = await this.charges.apply(pix.txid, {
        type: 'paid',
        endToEndId: pix.endToEndId,
        amountCents: decimalStringToCents(pix.valor),
        paidAt: new Date(pix.horario),
      });
      await this.events.remember(pix.endToEndId, pix.txid, pix);
      this.logger.log(`PIX ${pix.endToEndId} for txid ${pix.txid}: ${outcome}`);
    }
  }
}
