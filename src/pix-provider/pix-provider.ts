/** Port for the PSP (bank) PIX API. The rest of the app never sees HTTP details. */
export interface CreateCobInput {
  txid: string;
  amountCents: number;
  expiresInSeconds: number;
  description?: string;
  payer?: { name: string; document: string };
}

export type ProviderChargeStatus = 'ACTIVE' | 'COMPLETED' | 'REMOVED';

export interface ProviderPayment {
  endToEndId: string;
  amountCents: number;
  paidAt: Date;
}

export interface ProviderCharge {
  txid: string;
  status: ProviderChargeStatus;
  pixCopyPaste: string;
  createdAt: Date;
  expiresInSeconds: number;
  payments: ProviderPayment[];
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly statusCode: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export abstract class PixProvider {
  /** Idempotent: calling twice with the same txid returns the same charge. */
  abstract createCharge(input: CreateCobInput): Promise<ProviderCharge>;
  abstract getCharge(txid: string): Promise<ProviderCharge>;
}
