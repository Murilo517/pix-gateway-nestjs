export type IdempotencyBegin =
  /** First time we see this key: the caller must run the operation and then complete() or release(). */
  | { kind: 'started' }
  /** Same key and same request already finished: replay the stored response. */
  | { kind: 'replay'; status: number; body: unknown }
  /** Same key is being processed right now by another request. */
  | { kind: 'in-progress' }
  /** Same key was used with a different request body: a client bug. */
  | { kind: 'mismatch' };

/** Port for Idempotency-Key bookkeeping (see docs/adr/0003-idempotency-keys.md). */
export abstract class IdempotencyStore {
  abstract begin(scope: string, key: string, requestHash: string, ttlMs: number): Promise<IdempotencyBegin>;
  abstract complete(scope: string, key: string, status: number, body: unknown): Promise<void>;
  /** Forget the key so the client can retry (used after transient failures). */
  abstract release(scope: string, key: string): Promise<void>;
}
