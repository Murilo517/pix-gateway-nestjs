import { Charge } from '../charges/domain/charge';
import { ChargeRepository, ConcurrentUpdateError, NewCharge } from '../charges/domain/charge.repository';
import { PrismaService } from './prisma.service';

export class PrismaChargeRepository extends ChargeRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  create(data: NewCharge): Promise<Charge> {
    return this.prisma.charge.create({ data });
  }

  findById(id: string): Promise<Charge | null> {
    // Ids are UUIDs; anything else cannot exist and would make Postgres raise a cast error.
    if (!/^[0-9a-f-]{36}$/i.test(id)) return Promise.resolve(null);
    return this.prisma.charge.findUnique({ where: { id } });
  }

  findByTxid(txid: string): Promise<Charge | null> {
    return this.prisma.charge.findUnique({ where: { txid } });
  }

  async save(charge: Charge): Promise<Charge> {
    const { count } = await this.prisma.charge.updateMany({
      where: { id: charge.id, version: charge.version },
      data: {
        status: charge.status,
        pixCopyPaste: charge.pixCopyPaste,
        expiresAt: charge.expiresAt,
        paidAt: charge.paidAt,
        endToEndId: charge.endToEndId,
        lastCheckedAt: charge.lastCheckedAt,
        version: { increment: 1 },
      },
    });
    if (count === 0) throw new ConcurrentUpdateError(charge.id);
    return this.prisma.charge.findUniqueOrThrow({ where: { id: charge.id } });
  }

  async markChecked(id: string, at: Date): Promise<void> {
    await this.prisma.charge.update({ where: { id }, data: { lastCheckedAt: at } });
  }

  findPendingToReconcile(checkedBefore: Date, limit: number): Promise<Charge[]> {
    return this.prisma.charge.findMany({
      where: { status: 'PENDING', OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: checkedBefore } }] },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }
}
