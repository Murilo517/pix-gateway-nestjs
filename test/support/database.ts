import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

export interface TestDatabase {
  url: string;
  stop(): Promise<void>;
}

/**
 * Real Postgres (PGlite, compiled to WASM) behind a Postgres wire-protocol socket,
 * so tests use the same Prisma + pg driver as production without needing Docker.
 * Migrations are applied from prisma/migrations, exactly as `prisma migrate deploy` would.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const db = await PGlite.create();
  const migrationsDir = join(__dirname, '..', '..', 'prisma', 'migrations');
  for (const dir of readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).sort()) {
    await db.exec(readFileSync(join(migrationsDir, dir.name, 'migration.sql'), 'utf8'));
  }
  const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  await server.start();
  // getServerConn() returns "host:port" of the bound socket.
  const hostPort = server.getServerConn();
  return {
    url: `postgresql://postgres:postgres@${hostPort}/postgres?sslmode=disable`,
    async stop() {
      await server.stop();
      await db.close();
    },
  };
}
