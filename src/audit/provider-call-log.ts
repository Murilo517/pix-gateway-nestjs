export interface ProviderCallEntry {
  operation: string;
  method: string;
  url: string;
  attempt: number;
  statusCode: number | null;
  durationMs: number;
  error: string | null;
  requestBody: unknown;
  responseBody: unknown;
}

/** Port: where PSP calls are recorded. Financial integrations need this trail for disputes. */
export abstract class ProviderCallLog {
  abstract record(entry: ProviderCallEntry): Promise<void>;
}

const SENSITIVE_KEY = /token|secret|password|authorization|cpf|cnpj|document/i;

/** Deep-copies a JSON value replacing secrets and personal data (LGPD) with a marker. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        SENSITIVE_KEY.test(key) ? '[REDACTED]' : redact(inner),
      ]),
    );
  }
  return value;
}
