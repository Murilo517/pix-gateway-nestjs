/**
 * Charge aggregate and its state machine.
 *
 * PENDING ──paid──▶ PAID
 *    │
 *    ├──expired──▶ EXPIRED
 *    └──cancelled─▶ CANCELLED
 *
 * Every terminal state is final. Applying the same event twice is a no-op,
 * because webhooks and reconciliation can both report the same payment.
 */
export type ChargeStatus = 'PENDING' | 'PAID' | 'EXPIRED' | 'CANCELLED';

export interface Charge {
  id: string;
  txid: string;
  amountCents: number;
  description: string | null;
  payerName: string | null;
  payerDocument: string | null;
  status: ChargeStatus;
  pixCopyPaste: string | null;
  expiresAt: Date;
  paidAt: Date | null;
  endToEndId: string | null;
  lastCheckedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export type ChargeEvent =
  | { type: 'paid'; endToEndId: string; paidAt: Date; amountCents: number }
  | { type: 'expired' }
  | { type: 'cancelled' };

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: ChargeStatus,
    readonly event: ChargeEvent['type'],
  ) {
    super(`Cannot apply "${event}" to a charge in status ${from}`);
  }
}

export class AmountMismatchError extends Error {
  constructor(
    readonly expectedCents: number,
    readonly receivedCents: number,
  ) {
    super(`Paid amount ${receivedCents} does not match charge amount ${expectedCents}`);
  }
}

export type TransitionResult =
  | { changed: true; charge: Charge }
  | { changed: false; charge: Charge };

/** Pure function: returns the next state of the charge, never mutates the input. */
export function applyEvent(charge: Charge, event: ChargeEvent): TransitionResult {
  switch (event.type) {
    case 'paid': {
      if (charge.status === 'PAID') {
        if (charge.endToEndId === event.endToEndId) return { changed: false, charge };
        // A second, different payment for the same txid. Never overwrite the first one.
        throw new InvalidTransitionError(charge.status, event.type);
      }
      if (event.amountCents !== charge.amountCents) {
        throw new AmountMismatchError(charge.amountCents, event.amountCents);
      }
      // A PIX can settle a few seconds after the expiry we computed locally, so an
      // EXPIRED charge may still become PAID. Money received always wins.
      if (charge.status !== 'PENDING' && charge.status !== 'EXPIRED') {
        throw new InvalidTransitionError(charge.status, event.type);
      }
      return {
        changed: true,
        charge: { ...charge, status: 'PAID', endToEndId: event.endToEndId, paidAt: event.paidAt },
      };
    }
    case 'expired':
    case 'cancelled': {
      const target: ChargeStatus = event.type === 'expired' ? 'EXPIRED' : 'CANCELLED';
      if (charge.status === target) return { changed: false, charge };
      if (charge.status !== 'PENDING') throw new InvalidTransitionError(charge.status, event.type);
      return { changed: true, charge: { ...charge, status: target } };
    }
  }
}

/** BACEN rule for txid in immediate charges: 26 to 35 characters, [a-zA-Z0-9]. */
export const TXID_PATTERN = /^[a-zA-Z0-9]{26,35}$/;

export function newTxid(randomHex: () => string): string {
  const txid = randomHex().replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);
  if (!TXID_PATTERN.test(txid)) throw new Error('Generated txid does not match BACEN pattern');
  return txid;
}
