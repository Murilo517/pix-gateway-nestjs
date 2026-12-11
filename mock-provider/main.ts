import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startMockPsp } from './mock-psp';

/** Runs the mock PSP as a standalone process (used by docker-compose). */
async function main(): Promise<void> {
  const certs = process.env.CERTS_DIR ?? 'certs';
  const read = (name: string) => readFileSync(join(certs, name));
  const psp = await startMockPsp({
    port: Number(process.env.PORT ?? 8443),
    host: process.env.HOST ?? '0.0.0.0',
    tls: { cert: read('server.crt'), key: read('server.key'), ca: read('ca.crt') },
    clientId: process.env.PIX_CLIENT_ID ?? 'demo-client',
    clientSecret: process.env.PIX_CLIENT_SECRET ?? 'demo-secret',
    webhook: process.env.WEBHOOK_URL
      ? { url: process.env.WEBHOOK_URL, secret: process.env.WEBHOOK_SECRET ?? 'dev-webhook-secret-change-me' }
      : undefined,
  });
  console.log(`Mock PSP listening at ${psp.url} (mTLS required)`);
}

void main();
