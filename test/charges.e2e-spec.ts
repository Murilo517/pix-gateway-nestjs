import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { APP_CONFIG, loadConfig } from '../src/config/app-config';
import { PrismaService } from '../src/persistence/prisma.service';
import { hasValidCrc } from '../src/pix/brcode';
import { ReconciliationService } from '../src/reconciliation/reconciliation.service';
import { MockPsp, MockPspOptions, signWebhook, startMockPsp } from '../mock-provider/mock-psp';
import { loadDevCerts } from './support/certs';
import { startTestDatabase, TestDatabase } from './support/database';

const API_KEY = 'test-api-key';
const WEBHOOK_SECRET = 'test-webhook-secret-123';

describe('PIX gateway (e2e: HTTP API + Postgres + mTLS PSP + webhooks)', () => {
  let db: TestDatabase;
  let psp: MockPsp;
  let pspOptions: MockPspOptions;
  let app: INestApplication;
  let http: ReturnType<typeof request>;

  const createCharge = (body: object, key = randomUUID()) =>
    http.post('/v1/charges').set('x-api-key', API_KEY).set('Idempotency-Key', key).send(body);

  beforeAll(async () => {
    const certs = loadDevCerts();
    db = await startTestDatabase();
    pspOptions = { tls: { ...certs.server, ca: certs.ca }, clientId: 'gateway', clientSecret: 'psp-secret' };
    psp = await startMockPsp(pspOptions);

    const config = loadConfig({
      API_KEYS: API_KEY,
      DATABASE_URL: db.url,
      DATABASE_POOL_MAX: '1',
      PIX_BASE_URL: psp.url,
      PIX_CLIENT_ID: 'gateway',
      PIX_CLIENT_SECRET: 'psp-secret',
      PIX_RECEIVER_KEY: 'receiver@example.com',
      PIX_CLIENT_CERT_PATH: `${certs.dir}/client.crt`,
      PIX_CLIENT_KEY_PATH: `${certs.dir}/client.key`,
      PIX_CA_CERT_PATH: `${certs.dir}/ca.crt`,
      PIX_TIMEOUT_MS: '2000',
      WEBHOOK_SECRET,
      RECONCILIATION_INTERVAL_MS: '0', // driven manually in tests
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ rawBody: true, logger: false }));
    await app.listen(0, '127.0.0.1');
    const appUrl = await app.getUrl();
    pspOptions.webhook = { url: `${appUrl.replace('[::1]', '127.0.0.1')}/v1/webhooks/pix`, secret: WEBHOOK_SECRET };
    http = request(appUrl);
  });

  afterAll(async () => {
    await app?.close();
    await psp?.close();
    await db?.stop();
  });

  describe('authentication and validation', () => {
    it('rejects requests without an API key', async () => {
      const res = await http.post('/v1/charges').send({ amountCents: 100 });
      expect(res.status).toBe(401);
      expect(res.headers['content-type']).toContain('application/problem+json');
    });

    it('requires an Idempotency-Key', async () => {
      const res = await http.post('/v1/charges').set('x-api-key', API_KEY).send({ amountCents: 100 });
      expect(res.status).toBe(400);
      expect(res.body.detail).toMatch(/Idempotency-Key/);
    });

    it('returns every validation error in the problem details', async () => {
      const res = await createCharge({ amountCents: -5, expiresInSeconds: 10, payer: { name: 'X', document: '123' } });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ status: 400, detail: 'Request validation failed', instance: '/v1/charges' });
      expect(res.body.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining('amountCents'),
          expect.stringContaining('expiresInSeconds'),
          expect.stringContaining('document'),
        ]),
      );
    });

    it('returns 404 for unknown charges', async () => {
      const res = await http.get(`/v1/charges/${randomUUID()}`).set('x-api-key', API_KEY);
      expect(res.status).toBe(404);
    });
  });

  describe('creating charges', () => {
    it('creates a charge with a valid PIX copy-and-paste code', async () => {
      const res = await createCharge({
        amountCents: 1050,
        description: 'Membership June',
        payer: { name: 'Maria Silva', document: '12345678909' },
      });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'PENDING', amountCents: 1050, payerDocument: '***8909' });
      expect(res.body.txid).toMatch(/^[a-zA-Z0-9]{26,35}$/);
      expect(hasValidCrc(res.body.pixCopyPaste)).toBe(true);

      const fetched = await http.get(`/v1/charges/${res.body.id}`).set('x-api-key', API_KEY);
      expect(fetched.body).toEqual(res.body);
    });

    it('replays the original response when the same Idempotency-Key is retried', async () => {
      const key = randomUUID();
      const first = await createCharge({ amountCents: 700 }, key);
      const retry = await createCharge({ amountCents: 700 }, key);

      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body.id).toBe(first.body.id);
    });

    it('rejects reusing an Idempotency-Key with a different body', async () => {
      const key = randomUUID();
      await createCharge({ amountCents: 700 }, key);
      const res = await createCharge({ amountCents: 900 }, key);
      expect(res.status).toBe(422);
    });

    it('survives a PSP outage: 503 first, then the retry completes the same charge', async () => {
      const key = randomUUID();
      psp.failNext(3, 503); // exhausts the client's retry budget

      const failed = await createCharge({ amountCents: 4200 }, key);
      expect(failed.status).toBe(503);
      expect(failed.headers['retry-after']).toBeDefined();

      const retried = await createCharge({ amountCents: 4200 }, key);
      expect(retried.status).toBe(201);
      expect(retried.headers['idempotent-replayed']).toBeUndefined();

      // Same txid on both attempts: the PSP holds exactly one charge for this request.
      const prisma = app.get(PrismaService);
      expect(await prisma.charge.count({ where: { txid: retried.body.txid } })).toBe(1);
    });
  });

  describe('payments', () => {
    it('marks the charge as paid when the PSP webhook arrives, and ignores duplicates', async () => {
      const { body: charge } = await createCharge({ amountCents: 2500 });

      const endToEndId = await psp.pay(charge.txid);
      const paid = await http.get(`/v1/charges/${charge.id}`).set('x-api-key', API_KEY);
      expect(paid.body).toMatchObject({ status: 'PAID', endToEndId });

      // At-least-once delivery: the same notification again changes nothing.
      const body = JSON.stringify({ pix: [{ endToEndId, txid: charge.txid, valor: '25.00', horario: new Date().toISOString() }] });
      const duplicate = await http
        .post('/v1/webhooks/pix')
        .set('content-type', 'application/json')
        .set('x-pix-signature', signWebhook(body, WEBHOOK_SECRET))
        .send(body);
      expect(duplicate.status).toBe(204);
      const again = await http.get(`/v1/charges/${charge.id}`).set('x-api-key', API_KEY);
      expect(again.body).toEqual(paid.body);
    });

    it('rejects webhooks with an invalid signature', async () => {
      const body = JSON.stringify({ pix: [] });
      const res = await http
        .post('/v1/webhooks/pix')
        .set('content-type', 'application/json')
        .set('x-pix-signature', signWebhook(body, 'wrong-secret-xxxxxx'))
        .send(body);
      expect(res.status).toBe(401);
    });

    it('does not mark as paid when the amount received is different', async () => {
      const { body: charge } = await createCharge({ amountCents: 1000 });
      await psp.pay(charge.txid, { amount: '1.00' });
      const res = await http.get(`/v1/charges/${charge.id}`).set('x-api-key', API_KEY);
      expect(res.body.status).toBe('PENDING');
    });
  });

  describe('reconciliation', () => {
    it('recovers a payment whose webhook was lost', async () => {
      const { body: charge } = await createCharge({ amountCents: 3300 });
      await psp.pay(charge.txid, { deliverWebhook: false });

      const report = await app.get(ReconciliationService).runOnce(new Date(Date.now() + 120_000));
      expect(report.paid).toBeGreaterThanOrEqual(1);

      const res = await http.get(`/v1/charges/${charge.id}`).set('x-api-key', API_KEY);
      expect(res.body.status).toBe('PAID');
    });

    it('expires unpaid charges after their expiry', async () => {
      const { body: charge } = await createCharge({ amountCents: 100, expiresInSeconds: 60 });

      await app.get(ReconciliationService).runOnce(new Date(Date.now() + 5 * 60_000));

      const res = await http.get(`/v1/charges/${charge.id}`).set('x-api-key', API_KEY);
      expect(res.body.status).toBe('EXPIRED');
    });
  });

  describe('operations', () => {
    it('keeps an audit trail of PSP calls without secrets', async () => {
      const prisma = app.get(PrismaService);
      const calls = await prisma.providerCall.findMany({ where: { operation: 'oauthToken' } });
      expect(calls.length).toBeGreaterThan(0);
      expect(JSON.stringify(calls.map((c) => c.responseBody))).not.toMatch(/"access_token":"(?!\[REDACTED\])/);
    });

    it('reports health', async () => {
      const res = await http.get('/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    });

    it('serves the OpenAPI document', async () => {
      const res = await http.get('/docs-json');
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.paths)).toEqual(expect.arrayContaining(['/v1/charges', '/v1/charges/{id}']));
    });
  });
});
