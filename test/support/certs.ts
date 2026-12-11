import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DevCerts {
  dir: string;
  ca: Buffer;
  server: { cert: Buffer; key: Buffer };
  client: { cert: Buffer; key: Buffer };
}

/** Creates (once) and loads the throwaway mTLS certificates used by the tests. */
export function loadDevCerts(): DevCerts {
  const dir = join(__dirname, '..', '..', 'certs');
  execFileSync('bash', [join(__dirname, '..', '..', 'scripts', 'gen-dev-certs.sh'), dir]);
  const read = (name: string) => readFileSync(join(dir, name));
  return {
    dir,
    ca: read('ca.crt'),
    server: { cert: read('server.crt'), key: read('server.key') },
    client: { cert: read('client.crt'), key: read('client.key') },
  };
}
