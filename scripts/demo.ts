/**
 * One-command demo, no Docker needed: starts an embedded Postgres (PGlite),
 * the mock PSP (mTLS) and the gateway, then walks through a full payment.
 *
 *   npm run demo
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { startMockPsp } from '../mock-provider/mock-psp';
import { loadDevCerts } from '../test/support/certs';
import { startTestDatabase } from '../test/support/database';

const API_KEY = 'demo-key';
const WEBHOOK_SECRET = 'demo-webhook-secret-1234';

async function main(): Promise<void> {
  const certs = loadDevCerts();
  const db = await startTestDatabase();
  const pspOptions: Parameters<typeof startMockPsp>[0] = {
    tls: { ...certs.server, ca: certs.ca },
    clientId: 'demo-client',
    clientSecret: 'demo-secret',
  };
  const psp = await startMockPsp(pspOptions);

  Object.assign(process.env, {
    PORT: process.env.PORT ?? '3000',
    API_KEYS: API_KEY,
    DATABASE_URL: db.url,
    DATABASE_POOL_MAX: '1',
    PIX_BASE_URL: psp.url,
    PIX_CLIENT_ID: 'demo-client',
    PIX_CLIENT_SECRET: 'demo-secret',
    PIX_RECEIVER_KEY: 'demo@pix-gateway.dev',
    PIX_CLIENT_CERT_PATH: `${certs.dir}/client.crt`,
    PIX_CLIENT_KEY_PATH: `${certs.dir}/client.key`,
    PIX_CA_CERT_PATH: `${certs.dir}/ca.crt`,
    WEBHOOK_SECRET,
    RECONCILIATION_INTERVAL_MS: '15000',
  });

  const app = configureApp(await NestFactory.create(AppModule, { rawBody: true, logger: ['log', 'warn', 'error'] }));
  await app.listen(Number(process.env.PORT), '127.0.0.1');
  const base = `http://127.0.0.1:${process.env.PORT}`;
  pspOptions.webhook = { url: `${base}/v1/webhooks/pix`, secret: WEBHOOK_SECRET };

  const headers = { 'content-type': 'application/json', 'x-api-key': API_KEY, 'idempotency-key': `demo-${Date.now()}` };
  const created = await fetch(`${base}/v1/charges`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ amountCents: 1990, description: 'Demo charge' }),
  }).then((r) => r.json() as Promise<{ id: string; txid: string }>);
  console.log('\n1) Charge created:\n', created);

  await psp.pay(created.txid);
  const paid = await fetch(`${base}/v1/charges/${created.id}`, { headers }).then((r) => r.json() as Promise<{ id: string; txid: string }>);
  console.log('\n2) Payer paid, PSP sent a signed webhook. Charge now:\n', paid);

  console.log(`
Gateway running at ${base}
  API docs:  ${base}/docs
  Try it:    curl -s -X POST ${base}/v1/charges \\
               -H 'x-api-key: ${API_KEY}' -H 'Idempotency-Key: my-first-key-001' \\
               -H 'content-type: application/json' -d '{"amountCents": 1050}'
Press Ctrl+C to stop.`);
}

void main();
