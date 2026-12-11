import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, Server } from 'node:https';
import { IncomingMessage, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { buildDynamicBrCode } from '../src/pix/brcode';

/**
 * A small fake PSP that speaks the BACEN "API Pix" (v2) subset used by the gateway:
 *   POST /oauth/token          client credentials, Basic auth
 *   PUT  /v2/cob/{txid}        create an immediate charge (idempotent)
 *   GET  /v2/cob/{txid}        read a charge
 * Like real banks, it only accepts mTLS connections with a client certificate signed by its CA.
 *
 * Test controls (not part of the BACEN API):
 *   mock.pay(txid)             simulate the payer paying, then deliver a signed webhook
 *   mock.failNext(n, status)   make the next n API calls fail with `status` (default 503)
 *   mock.revokeTokens()        invalidate every issued token (forces a 401)
 */
export interface MockPspOptions {
  port?: number;
  host?: string;
  tls: { cert: string | Buffer; key: string | Buffer; ca: string | Buffer };
  clientId: string;
  clientSecret: string;
  tokenTtlSeconds?: number;
  webhook?: { url: string; secret: string };
}

interface Cob {
  txid: string;
  status: 'ATIVA' | 'CONCLUIDA' | 'REMOVIDA_PELO_USUARIO_RECEBEDOR' | 'REMOVIDA_PELO_PSP';
  calendario: { criacao: string; expiracao: number };
  valor: { original: string };
  chave: string;
  devedor?: Record<string, string>;
  solicitacaoPagador?: string;
  location: string;
  pixCopiaECola: string;
  pix?: Array<{ endToEndId: string; txid: string; valor: string; horario: string; chave: string }>;
}

export interface MockPsp {
  url: string;
  requests: Array<{ method: string; path: string; status: number }>;
  pay(txid: string, options?: { amount?: string; deliverWebhook?: boolean }): Promise<string>;
  failNext(count: number, status?: number): void;
  revokeTokens(): void;
  close(): Promise<void>;
}

export function signWebhook(body: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

function endToEndId(): string {
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 12);
  return `E00000000${stamp}${randomBytes(6).toString('hex').slice(0, 11)}`;
}

export async function startMockPsp(options: MockPspOptions): Promise<MockPsp> {
  const cobs = new Map<string, Cob>();
  const tokens = new Set<string>();
  const faults: number[] = [];
  const requests: MockPsp['requests'] = [];

  const send = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  const problem = (res: ServerResponse, status: number, title: string) =>
    send(res, status, { type: `https://pix.bcb.gov.br/api/v2/error/${title}`, title, status });

  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'https://mock-psp');
    const path = url.pathname;

    if (req.method === 'POST' && path === '/oauth/token') {
      const expected = `Basic ${Buffer.from(`${options.clientId}:${options.clientSecret}`).toString('base64')}`;
      const body = await readBody(req);
      if (req.headers.authorization !== expected) return problem(res, 401, 'invalid_client');
      if (new URLSearchParams(body).get('grant_type') !== 'client_credentials') {
        return problem(res, 400, 'unsupported_grant_type');
      }
      const token = randomBytes(24).toString('base64url');
      tokens.add(token);
      return send(res, 200, {
        access_token: token,
        token_type: 'Bearer',
        expires_in: options.tokenTtlSeconds ?? 300,
        scope: 'cob.write cob.read',
      });
    }

    const fault = faults.shift();
    if (fault) return problem(res, fault, 'ServicoIndisponivel');

    const bearer = req.headers.authorization?.replace(/^Bearer /, '');
    if (!bearer || !tokens.has(bearer)) return problem(res, 401, 'AcessoNegado');

    const match = /^\/v2\/cob\/([a-zA-Z0-9]{26,35})$/.exec(path);
    if (!match) return problem(res, 404, 'NaoEncontrado');
    const txid = match[1]!;

    if (req.method === 'GET') {
      const cob = cobs.get(txid);
      return cob ? send(res, 200, cob) : problem(res, 404, 'CobrancaNaoEncontrada');
    }

    if (req.method === 'PUT') {
      const existing = cobs.get(txid);
      if (existing) return send(res, 200, existing); // idempotent create
      const input = JSON.parse((await readBody(req)) || '{}') as Partial<Cob>;
      if (!input.valor?.original || !input.chave) return problem(res, 400, 'CobrancaInvalida');
      const location = `mock-psp.local/qr/v2/${randomUUID().replace(/-/g, '')}`;
      const cob: Cob = {
        txid,
        status: 'ATIVA',
        calendario: { criacao: new Date().toISOString(), expiracao: input.calendario?.expiracao ?? 3600 },
        valor: input.valor,
        chave: input.chave,
        ...(input.devedor && { devedor: input.devedor }),
        ...(input.solicitacaoPagador && { solicitacaoPagador: input.solicitacaoPagador }),
        location,
        pixCopiaECola: buildDynamicBrCode({ location, merchantName: 'PIX GATEWAY DEMO', merchantCity: 'BRASILIA' }),
      };
      cobs.set(txid, cob);
      return send(res, 201, cob);
    }

    return problem(res, 405, 'MetodoNaoPermitido');
  };

  const server: Server = createServer(
    { cert: options.tls.cert, key: options.tls.key, ca: options.tls.ca, requestCert: true, rejectUnauthorized: true },
    (req, res) => {
      handle(req, res)
        .catch(() => problem(res, 500, 'ErroInterno'))
        .finally(() => requests.push({ method: req.method ?? '', path: req.url ?? '', status: res.statusCode }));
    },
  );

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `https://localhost:${port}`,
    requests,
    async pay(txid, payOptions = {}) {
      const cob = cobs.get(txid);
      if (!cob) throw new Error(`Unknown txid ${txid}`);
      const pix = {
        endToEndId: endToEndId(),
        txid,
        valor: payOptions.amount ?? cob.valor.original,
        horario: new Date().toISOString(),
        chave: cob.chave,
      };
      cob.status = 'CONCLUIDA';
      cob.pix = [...(cob.pix ?? []), pix];
      if (options.webhook && payOptions.deliverWebhook !== false) {
        const body = JSON.stringify({ pix: [pix] });
        const response = await fetch(options.webhook.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-pix-signature': signWebhook(body, options.webhook.secret) },
          body,
        });
        if (!response.ok) throw new Error(`Webhook delivery failed with HTTP ${response.status}`);
      }
      return pix.endToEndId;
    },
    failNext(count, status = 503) {
      for (let i = 0; i < count; i++) faults.push(status);
    },
    revokeTokens() {
      tokens.clear();
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
