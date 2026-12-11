import { connect } from 'node:tls';
import { ProviderCallEntry, ProviderCallLog } from '../src/audit/provider-call-log';
import { BcbPixProvider } from '../src/pix-provider/bcb-pix-provider';
import { ProviderError } from '../src/pix-provider/pix-provider';
import { hasValidCrc } from '../src/pix/brcode';
import { MockPsp, startMockPsp } from '../mock-provider/mock-psp';
import { loadDevCerts } from './support/certs';

class MemoryCallLog extends ProviderCallLog {
  entries: ProviderCallEntry[] = [];
  async record(entry: ProviderCallEntry) {
    this.entries.push(entry);
  }
}

const certs = loadDevCerts();
const txid = (n: number) => `txid${n.toString().padStart(28, '0')}`;

describe('BcbPixProvider against the mock PSP (real HTTPS + mTLS)', () => {
  let psp: MockPsp;
  let audit: MemoryCallLog;
  let provider: BcbPixProvider;

  beforeEach(async () => {
    psp = await startMockPsp({
      tls: { ...certs.server, ca: certs.ca },
      clientId: 'client',
      clientSecret: 'secret',
    });
    audit = new MemoryCallLog();
    provider = new BcbPixProvider(
      {
        baseUrl: psp.url,
        clientId: 'client',
        clientSecret: 'secret',
        receiverKey: 'receiver-key',
        tls: { ...certs.client, ca: certs.ca },
        timeoutMs: 2000,
        retry: { baseDelayMs: 1, maxDelayMs: 5 },
      },
      audit,
    );
  });

  afterEach(async () => {
    await provider.close();
    await psp.close();
  });

  it('creates a charge and returns a valid BR Code', async () => {
    const charge = await provider.createCharge({ txid: txid(1), amountCents: 1050, expiresInSeconds: 600 });

    expect(charge).toMatchObject({ txid: txid(1), status: 'ACTIVE', expiresInSeconds: 600, payments: [] });
    expect(hasValidCrc(charge.pixCopyPaste)).toBe(true);
  });

  it('is idempotent: creating the same txid twice returns the same charge', async () => {
    const first = await provider.createCharge({ txid: txid(2), amountCents: 100, expiresInSeconds: 600 });
    const second = await provider.createCharge({ txid: txid(2), amountCents: 100, expiresInSeconds: 600 });
    expect(second.pixCopyPaste).toBe(first.pixCopyPaste);
  });

  it('reuses one OAuth token across calls', async () => {
    await provider.createCharge({ txid: txid(3), amountCents: 100, expiresInSeconds: 600 });
    await provider.getCharge(txid(3));
    await provider.getCharge(txid(3));
    expect(psp.requests.filter((r) => r.path === '/oauth/token')).toHaveLength(1);
  });

  it('retries transient PSP failures (503) and succeeds', async () => {
    psp.failNext(2, 503);
    const charge = await provider.createCharge({ txid: txid(4), amountCents: 100, expiresInSeconds: 600 });
    expect(charge.status).toBe('ACTIVE');
    expect(audit.entries.filter((e) => e.operation === 'createCharge').map((e) => e.statusCode)).toEqual([
      503, 503, 201,
    ]);
  });

  it('gives up after the retry budget and reports a retryable error', async () => {
    psp.failNext(5, 503);
    const error = await provider
      .createCharge({ txid: txid(5), amountCents: 100, expiresInSeconds: 600 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).retryable).toBe(true);
  });

  it('gets a fresh token when the PSP revokes the current one', async () => {
    await provider.createCharge({ txid: txid(6), amountCents: 100, expiresInSeconds: 600 });
    psp.revokeTokens();
    const charge = await provider.getCharge(txid(6));
    expect(charge.txid).toBe(txid(6));
    expect(psp.requests.filter((r) => r.path === '/oauth/token')).toHaveLength(2);
  });

  it('does not retry client errors such as 404', async () => {
    await expect(provider.getCharge(txid(7))).rejects.toMatchObject({ statusCode: 404, retryable: false });
    expect(audit.entries.filter((e) => e.operation === 'getCharge')).toHaveLength(1);
  });

  it('reads payments after the payer pays', async () => {
    await provider.createCharge({ txid: txid(8), amountCents: 2500, expiresInSeconds: 600 });
    const endToEndId = await psp.pay(txid(8));
    const charge = await provider.getCharge(txid(8));
    expect(charge.status).toBe('COMPLETED');
    expect(charge.payments).toEqual([{ endToEndId, amountCents: 2500, paidAt: expect.any(Date) }]);
  });

  it('redacts secrets and personal data in the audit trail', async () => {
    await provider.createCharge({
      txid: txid(9),
      amountCents: 100,
      expiresInSeconds: 600,
      payer: { name: 'Maria', document: '12345678909' },
    });
    const tokenCall = audit.entries.find((e) => e.operation === 'oauthToken');
    const createCall = audit.entries.find((e) => e.operation === 'createCharge');
    expect(tokenCall?.responseBody).toMatchObject({ access_token: '[REDACTED]' });
    expect(createCall?.requestBody).toMatchObject({ devedor: { nome: 'Maria', cpf: '[REDACTED]' } });
  });

  it('the PSP refuses connections without a client certificate (mTLS)', async () => {
    const port = Number(new URL(psp.url).port);
    const outcome = await new Promise<string>((resolve) => {
      const socket = connect({ host: '127.0.0.1', port, ca: certs.ca, servername: 'localhost' }, () => {
        socket.write('GET /v2/cob/x HTTP/1.1\r\nHost: localhost\r\n\r\n');
      });
      socket.on('data', () => resolve('served'));
      socket.on('error', () => resolve('rejected'));
      socket.on('close', () => resolve('rejected'));
    });
    expect(outcome).toBe('rejected');
  });
});
