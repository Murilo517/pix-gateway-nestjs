import { Charge } from './charge';

export type NewCharge = Pick<
  Charge,
  'txid' | 'amountCents' | 'description' | 'payerName' | 'payerDocument' | 'status' | 'pixCopyPaste' | 'expiresAt'
>;

export class ConcurrentUpdateError extends Error {
  constructor(id: string) {
    super(`Charge ${id} was modified concurrently`);
  }
}

/** Port. Implemented by Prisma in production and in memory in unit tests. */
export abstract class ChargeRepository {
  abstract create(data: NewCharge): Promise<Charge>;
  abstract findById(id: string): Promise<Charge | null>;
  abstract findByTxid(txid: string): Promise<Charge | null>;
  /**
   * Persists a new state only if nobody changed the row since it was read
   * (compare-and-set on `version`). Throws ConcurrentUpdateError otherwise.
   */
  abstract save(charge: Charge): Promise<Charge>;
  abstract markChecked(id: string, at: Date): Promise<void>;
  /** PENDING charges not checked against the PSP since `checkedBefore`, oldest first. */
  abstract findPendingToReconcile(checkedBefore: Date, limit: number): Promise<Charge[]>;
}
