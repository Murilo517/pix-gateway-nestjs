import { readFileSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { ProviderCallLog } from './audit/provider-call-log';
import { ChargesController } from './charges/charges.controller';
import { ChargesService } from './charges/charges.service';
import { ChargeRepository } from './charges/domain/charge.repository';
import { ApiKeyGuard } from './common/api-key.guard';
import { APP_CONFIG, AppConfig, loadConfig } from './config/app-config';
import { HealthController } from './health.controller';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor';
import { IdempotencyStore } from './idempotency/idempotency-store';
import { PrismaChargeRepository } from './persistence/prisma-charge.repository';
import { PrismaIdempotencyStore } from './persistence/prisma-idempotency.store';
import { PrismaProviderCallLog } from './persistence/prisma-provider-call.log';
import { PrismaWebhookEventStore } from './persistence/prisma-webhook-event.store';
import { PrismaService } from './persistence/prisma.service';
import { BcbPixProvider } from './pix-provider/bcb-pix-provider';
import { PixProvider } from './pix-provider/pix-provider';
import { ReconciliationService } from './reconciliation/reconciliation.service';
import { PixWebhookController } from './webhooks/pix-webhook.controller';
import { WebhookEventStore } from './webhooks/webhook-event-store';

/**
 * Wiring only. Domain and application code depend on abstract ports
 * (ChargeRepository, PixProvider, ...); this module picks the adapters.
 */
@Module({
  controllers: [ChargesController, PixWebhookController, HealthController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    {
      provide: PrismaService,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new PrismaService(config.DATABASE_URL, config.DATABASE_POOL_MAX),
    },
    { provide: ChargeRepository, inject: [PrismaService], useFactory: (p: PrismaService) => new PrismaChargeRepository(p) },
    { provide: IdempotencyStore, inject: [PrismaService], useFactory: (p: PrismaService) => new PrismaIdempotencyStore(p) },
    { provide: WebhookEventStore, inject: [PrismaService], useFactory: (p: PrismaService) => new PrismaWebhookEventStore(p) },
    { provide: ProviderCallLog, inject: [PrismaService], useFactory: (p: PrismaService) => new PrismaProviderCallLog(p) },
    {
      provide: PixProvider,
      inject: [APP_CONFIG, ProviderCallLog],
      useFactory: (config: AppConfig, audit: ProviderCallLog) =>
        new BcbPixProvider(
          {
            baseUrl: config.PIX_BASE_URL,
            clientId: config.PIX_CLIENT_ID,
            clientSecret: config.PIX_CLIENT_SECRET,
            receiverKey: config.PIX_RECEIVER_KEY,
            tls: {
              cert: readFileSync(config.PIX_CLIENT_CERT_PATH),
              key: readFileSync(config.PIX_CLIENT_KEY_PATH),
              ca: config.PIX_CA_CERT_PATH ? readFileSync(config.PIX_CA_CERT_PATH) : undefined,
            },
            timeoutMs: config.PIX_TIMEOUT_MS,
          },
          audit,
        ),
    },
    {
      provide: ChargesService,
      inject: [ChargeRepository, PixProvider],
      useFactory: (charges: ChargeRepository, provider: PixProvider) => new ChargesService(charges, provider),
    },
    ReconciliationService,
    ApiKeyGuard,
    IdempotencyInterceptor,
  ],
})
export class AppModule {}
