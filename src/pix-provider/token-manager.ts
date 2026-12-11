export interface AccessToken {
  value: string;
  expiresInSeconds: number;
}

/**
 * Caches the OAuth2 client-credentials token and refreshes it before it expires.
 *
 * - `refreshSkewMs`: refresh a little early, so a token never expires mid-request.
 * - single-flight: if 50 requests need a token at the same time, only one call
 *   goes to the PSP's token endpoint and the other 49 wait for it.
 * - `invalidate()`: used after a 401, when the PSP revoked the token early.
 */
export class TokenManager {
  private cached: { value: string; expiresAt: number } | null = null;
  private inFlight: Promise<string> | null = null;

  constructor(
    private readonly fetchToken: () => Promise<AccessToken>,
    private readonly refreshSkewMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async get(): Promise<string> {
    if (this.cached && this.now() < this.cached.expiresAt - this.refreshSkewMs) return this.cached.value;
    if (!this.inFlight) {
      this.inFlight = this.fetchToken()
        .then((token) => {
          this.cached = { value: token.value, expiresAt: this.now() + token.expiresInSeconds * 1000 };
          return token.value;
        })
        .finally(() => {
          this.inFlight = null;
        });
    }
    return this.inFlight;
  }

  invalidate(token?: string): void {
    if (!token || this.cached?.value === token) this.cached = null;
  }
}
