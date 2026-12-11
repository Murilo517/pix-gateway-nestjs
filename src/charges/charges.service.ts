import { createHash } from 'node:crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PixProvider } from '../pix-provider/pix-provider';
import { AmountMismatchError, applyEvent, Charge, ChargeEvent, InvalidTransitionError } from './domain/charge';
import { ChargeRepository, ConcurrentUpdateError } from './domain/charge.repository';

export interface CreateChargeCommand {
  amountCents: number;
  description?: string;
  expiresInSeconds: number;
  payer?: { name: string; document: string };
}

export interface RequestContext {
  clientId: string;
  idempotencyKey: string;
}

export type PaymentOutcome = 'applied' | 'duplicate' | 'unknown-charge' | 'rejected';

/**
 * Derives the PIX txid from the client and its Idempotency-Key. If the PSP call
 * fails halfway and the client retries with the same key, we reuse the same txid,
 * so the PSP (PUT /cob/{txid}) returns the charge it may already have created
 * instead of creating a second one.
 */
export function deriveTxid(clientId: string, idempotencyKey: string): string {
  return createHash('sha256').update(`${clientId}:${idempotencyKey}`).digest('hex').slice(0, 32);
}

@Injectable()
export class ChargesService {
  private readonly logger = new Logger(ChargesService.name);

  constructor(
    private readonly charges: ChargeRepository,
    private readonly provider: PixProvider,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(command: CreateChargeCommand, context: RequestContext): Promise<Charge> {
    const txid = deriveTxid(context.clientId, context.idempotencyKey);

    // 1. Persist first, so a crash after the PSP call never leaves an untracked charge.
    let charge =
      (await this.charges.findByTxid(txid)) ??
      (await this.charges.create({
        txid,
        amountCents: command.amountCents,
        description: command.description ?? null,
        payerName: command.payer?.name ?? null,
        payerDocument: command.payer?.document ?? null,
        status: 'PENDING',
        pixCopyPaste: null,
        expiresAt: new Date(this.now().getTime() + command.expiresInSeconds * 1000),
      }));
    if (charge.pixCopyPaste) return charge;

    // 2. Register at the PSP. Safe to repeat: same txid, same charge.
    const remote = await this.provider.createCharge({
      txid,
      amountCents: command.amountCents,
      expiresInSeconds: command.expiresInSeconds,
      description: command.description,
      payer: command.payer,
    });

    // 3. Store the QR code payload and the PSP's view of the expiry.
    charge = await this.charges.save({
      ...charge,
      pixCopyPaste: remote.pixCopyPaste,
      expiresAt: new Date(remote.createdAt.getTime() + remote.expiresInSeconds * 1000),
    });
    this.logger.log(`Charge ${charge.id} created (txid ${txid}, ${charge.amountCents} cents)`);
    return charge;
  }

  async getById(id: string): Promise<Charge> {
    const charge = await this.charges.findById(id);
    if (!charge) throw new NotFoundException(`Charge ${id} not found`);
    return charge;
  }

  /** Applies an event coming from a webhook or from reconciliation. Never throws for business errors. */
  async apply(txid: string, event: ChargeEvent): Promise<PaymentOutcome> {
    // Optimistic concurrency: a webhook and the reconciliation job may update the same charge.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const charge = await this.charges.findByTxid(txid);
      if (!charge) {
        this.logger.warn(`Event "${event.type}" for unknown txid ${txid}`);
        return 'unknown-charge';
      }
      try {
        const result = applyEvent(charge, event);
        if (!result.changed) return 'duplicate';
        await this.charges.save(result.charge);
        this.logger.log(`Charge ${charge.id}: ${charge.status} -> ${result.charge.status}`);
        return 'applied';
      } catch (error) {
        if (error instanceof ConcurrentUpdateError && attempt < 3) continue;
        if (error instanceof AmountMismatchError || error instanceof InvalidTransitionError) {
          // Money moved in an unexpected way: needs a human, but retrying will not help.
          this.logger.error(`Rejected "${event.type}" for charge ${charge.id}: ${error.message}`);
          return 'rejected';
        }
        throw error;
      }
    }
    throw new ConcurrentUpdateError(txid);
  }
}
