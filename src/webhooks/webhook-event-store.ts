/** Port: remembers which PIX payments (by endToEndId) were already processed. */
export abstract class WebhookEventStore {
  abstract seen(endToEndId: string): Promise<boolean>;
  abstract remember(endToEndId: string, txid: string, payload: unknown): Promise<void>;
}
