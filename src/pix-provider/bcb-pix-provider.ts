import { performance } from 'node:perf_hooks';
import { Agent, errors as undiciErrors, request } from 'undici';
import { z } from 'zod';
import { ProviderCallLog, redact } from '../audit/provider-call-log';
import { centsToDecimalString, decimalStringToCents } from '../common/money';
import { CreateCobInput, PixProvider, ProviderCharge, ProviderChargeStatus, ProviderError } from './pix-provider';
import { RetryOptions, withRetry } from './retry';
import { TokenManager } from './token-manager';

export interface BcbPixProviderOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** The receiver's PIX key ("chave"), registered at the PSP. */
  receiverKey: string;
  /** mTLS client certificate and key issued by the PSP, plus an optional private CA. */
  tls: { cert: string | Buffer; key: string | Buffer; ca?: string | Buffer };
  timeoutMs: number;
  retry?: Partial<Omit<RetryOptions, 'shouldRetry'>>;
}

// Responses from the PSP are external input: validate them instead of trusting them.
const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().int().positive(),
});

const cobResponse = z.object({
  txid: z.string(),
  status: z.enum(['ATIVA', 'CONCLUIDA', 'REMOVIDA_PELO_USUARIO_RECEBEDOR', 'REMOVIDA_PELO_PSP']),
  pixCopiaECola: z.string(),
  calendario: z.object({ criacao: z.string(), expiracao: z.coerce.number().int() }),
  pix: z
    .array(z.object({ endToEndId: z.string(), valor: z.string(), horario: z.string() }))
    .optional()
    .default([]),
});

const STATUS_MAP: Record<z.infer<typeof cobResponse>['status'], ProviderChargeStatus> = {
  ATIVA: 'ACTIVE',
  CONCLUIDA: 'COMPLETED',
  REMOVIDA_PELO_USUARIO_RECEBEDOR: 'REMOVED',
  REMOVIDA_PELO_PSP: 'REMOVED',
};

const NETWORK_ERRORS = [
  undiciErrors.ConnectTimeoutError,
  undiciErrors.HeadersTimeoutError,
  undiciErrors.BodyTimeoutError,
  undiciErrors.SocketError,
];

function isNetworkError(error: unknown): boolean {
  if (NETWORK_ERRORS.some((type) => error instanceof type)) return true;
  const code = (error as { code?: string } | null)?.code;
  return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EPIPE';
}

/**
 * Client for the standard BACEN "API Pix" (v2), as exposed by Brazilian banks.
 *
 * Reliability features:
 * - mTLS on every connection (client certificate issued by the bank);
 * - OAuth2 client credentials with cached, early-refreshed, single-flight tokens;
 * - retries with backoff + jitter only for safe cases (network errors, 401 once, 429, 5xx);
 *   charge creation is a PUT on a txid we generate, so retrying it cannot create duplicates;
 * - every attempt written to the audit log, with secrets and personal data redacted.
 */
export class BcbPixProvider extends PixProvider {
  private readonly agent: Agent;
  private readonly tokens: TokenManager;
  private readonly retry: Omit<RetryOptions, 'shouldRetry'>;

  constructor(
    private readonly options: BcbPixProviderOptions,
    private readonly audit: ProviderCallLog,
  ) {
    super();
    this.agent = new Agent({
      connect: { cert: options.tls.cert, key: options.tls.key, ca: options.tls.ca, timeout: options.timeoutMs },
      headersTimeout: options.timeoutMs,
      bodyTimeout: options.timeoutMs,
    });
    this.tokens = new TokenManager(() => this.requestToken());
    this.retry = { attempts: 3, baseDelayMs: 200, maxDelayMs: 2000, ...options.retry };
  }

  async createCharge(input: CreateCobInput): Promise<ProviderCharge> {
    const body = {
      calendario: { expiracao: input.expiresInSeconds },
      ...(input.payer && {
        devedor: {
          nome: input.payer.name,
          [input.payer.document.length === 11 ? 'cpf' : 'cnpj']: input.payer.document,
        },
      }),
      valor: { original: centsToDecimalString(input.amountCents) },
      chave: this.options.receiverKey,
      ...(input.description && { solicitacaoPagador: input.description }),
    };
    const response = await this.authorizedCall('createCharge', 'PUT', `/v2/cob/${input.txid}`, body);
    return this.toCharge(response);
  }

  async getCharge(txid: string): Promise<ProviderCharge> {
    const response = await this.authorizedCall('getCharge', 'GET', `/v2/cob/${txid}`);
    return this.toCharge(response);
  }

  async close(): Promise<void> {
    await this.agent.close();
  }

  private toCharge(raw: unknown): ProviderCharge {
    const parsed = cobResponse.safeParse(raw);
    if (!parsed.success) throw new ProviderError(`Unexpected PSP response: ${parsed.error.message}`, null, false);
    const cob = parsed.data;
    return {
      txid: cob.txid,
      status: STATUS_MAP[cob.status],
      pixCopyPaste: cob.pixCopiaECola,
      createdAt: new Date(cob.calendario.criacao),
      expiresInSeconds: cob.calendario.expiracao,
      payments: cob.pix.map((pix) => ({
        endToEndId: pix.endToEndId,
        amountCents: decimalStringToCents(pix.valor),
        paidAt: new Date(pix.horario),
      })),
    };
  }

  private async requestToken() {
    const basic = Buffer.from(`${this.options.clientId}:${this.options.clientSecret}`).toString('base64');
    const raw = await withRetry(
      (attempt) =>
        this.send('oauthToken', 'POST', '/oauth/token', attempt, {
          headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
          body: 'grant_type=client_credentials',
          auditBody: { grant_type: 'client_credentials' },
        }),
      { ...this.retry, shouldRetry: (error) => error instanceof ProviderError && error.retryable },
    );
    const token = tokenResponse.parse(raw);
    return { value: token.access_token, expiresInSeconds: token.expires_in };
  }

  private authorizedCall(operation: string, method: 'GET' | 'PUT', path: string, body?: unknown) {
    return withRetry(
      async (attempt) => {
        const token = await this.tokens.get();
        try {
          return await this.send(operation, method, path, attempt, {
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            auditBody: body,
          });
        } catch (error) {
          // Token revoked or rotated by the PSP before its expiry: drop it and retry once.
          if (error instanceof ProviderError && error.statusCode === 401) this.tokens.invalidate(token);
          throw error;
        }
      },
      { ...this.retry, shouldRetry: (error) => error instanceof ProviderError && error.retryable },
    );
  }

  private async send(
    operation: string,
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    attempt: number,
    init: { headers: Record<string, string>; body?: string; auditBody?: unknown },
  ): Promise<unknown> {
    const url = new URL(path, this.options.baseUrl).toString();
    const started = performance.now();
    let statusCode: number | null = null;
    let responseBody: unknown = null;
    let failure: string | null = null;
    try {
      const response = await request(url, {
        method,
        headers: init.headers,
        body: init.body,
        dispatcher: this.agent,
      });
      statusCode = response.statusCode;
      const text = await response.body.text();
      responseBody = text ? safeJson(text) : null;

      if (statusCode >= 400) {
        const retryable = statusCode === 401 || statusCode === 429 || statusCode >= 500;
        throw new ProviderError(`PSP returned HTTP ${statusCode} on ${operation}`, statusCode, retryable);
      }
      return responseBody;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(`PSP unreachable on ${operation}: ${failure}`, null, isNetworkError(error));
    } finally {
      // Auditing must never break the payment flow.
      await this.audit
        .record({
          operation,
          method,
          url,
          attempt,
          statusCode,
          durationMs: Math.round(performance.now() - started),
          error: failure,
          requestBody: redact(init.auditBody ?? null),
          responseBody: redact(responseBody),
        })
        .catch(() => undefined);
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 2000) };
  }
}
