import { ProviderCallEntry, ProviderCallLog } from '../audit/provider-call-log';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from './prisma.service';

export class PrismaProviderCallLog extends ProviderCallLog {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async record(entry: ProviderCallEntry): Promise<void> {
    await this.prisma.providerCall.create({
      data: {
        ...entry,
        requestBody: (entry.requestBody ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        responseBody: (entry.responseBody ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      },
    });
  }
}
