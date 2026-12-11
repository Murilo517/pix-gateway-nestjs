import { Prisma } from '../generated/prisma/client';
import { IdempotencyBegin, IdempotencyStore } from '../idempotency/idempotency-store';
import { PrismaService } from './prisma.service';

export class PrismaIdempotencyStore extends IdempotencyStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly now: () => Date = () => new Date(),
  ) {
    super();
  }

  async begin(scope: string, key: string, requestHash: string, ttlMs: number): Promise<IdempotencyBegin> {
    const expiresAt = new Date(this.now().getTime() + ttlMs);
    // INSERT ... ON CONFLICT DO NOTHING on the (scope, key) primary key: the insert is the lock,
    // only one concurrent request can claim the key, and no exception drives the control flow.
    for (let attempt = 0; attempt < 2; attempt++) {
      const { count } = await this.prisma.idempotencyRecord.createMany({
        data: [{ scope, key, requestHash, state: 'IN_PROGRESS', expiresAt }],
        skipDuplicates: true,
      });
      if (count === 1) return { kind: 'started' };
      const existing = await this.prisma.idempotencyRecord.findUnique({ where: { scope_key: { scope, key } } });
      if (!existing) continue; // released in between: try to claim it again
      if (existing.expiresAt < this.now()) {
        await this.prisma.idempotencyRecord.deleteMany({ where: { scope, key, expiresAt: existing.expiresAt } });
        continue;
      }
      if (existing.requestHash !== requestHash) return { kind: 'mismatch' };
      if (existing.state === 'IN_PROGRESS') return { kind: 'in-progress' };
      return { kind: 'replay', status: existing.responseStatus ?? 200, body: existing.responseBody };
    }
    return { kind: 'in-progress' };
  }

  async complete(scope: string, key: string, status: number, body: unknown): Promise<void> {
    await this.prisma.idempotencyRecord.update({
      where: { scope_key: { scope, key } },
      data: { state: 'COMPLETED', responseStatus: status, responseBody: body as Prisma.InputJsonValue },
    });
  }

  async release(scope: string, key: string): Promise<void> {
    await this.prisma.idempotencyRecord.deleteMany({ where: { scope, key } });
  }
}
