import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ChargesService } from '../charges/charges.service';
import { Charge } from '../charges/domain/charge';
import { ChargeRepository } from '../charges/domain/charge.repository';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { PixProvider, ProviderError } from '../pix-provider/pix-provider';

export interface ReconciliationReport {
  checked: number;
  paid: number;
  expired: number;
  cancelled: number;
  failed: number;
}

/**
 * Webhooks get lost (PSP outage, our deploy, a firewall). This job asks the PSP
 * about every PENDING charge that was not checked recently and fixes our state,
 * so missing a webhook delays a status update but never loses a payment.
 */
@Injectable()
export class ReconciliationService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ReconciliationService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly charges: ChargeRepository,
    private readonly chargesService: ChargesService,
    private readonly provider: PixProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    const interval = this.config.RECONCILIATION_INTERVAL_MS;
    if (interval > 0) this.timer = setInterval(() => void this.runOnce(), interval).unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(now = new Date(), batchSize = 100): Promise<ReconciliationReport> {
    const report: ReconciliationReport = { checked: 0, paid: 0, expired: 0, cancelled: 0, failed: 0 };
    if (this.running) return report; // never overlap two runs
    this.running = true;
    try {
      const checkedBefore = new Date(now.getTime() - Math.max(this.config.RECONCILIATION_INTERVAL_MS, 30_000));
      const pending = await this.charges.findPendingToReconcile(checkedBefore, batchSize);
      for (const charge of pending) {
        report.checked++;
        try {
          const outcome = await this.reconcile(charge, now);
          if (outcome) report[outcome]++;
          await this.charges.markChecked(charge.id, now);
        } catch (error) {
          report.failed++;
          this.logger.warn(`Could not reconcile charge ${charge.id}: ${(error as Error).message}`);
        }
      }
      if (report.checked > 0) this.logger.log(`Reconciliation: ${JSON.stringify(report)}`);
      return report;
    } finally {
      this.running = false;
    }
  }

  private async reconcile(charge: Charge, now: Date): Promise<'paid' | 'expired' | 'cancelled' | null> {
    let remote;
    try {
      remote = await this.provider.getCharge(charge.txid);
    } catch (error) {
      // Creation failed before reaching the PSP and the client never retried: close it.
      const ageMs = now.getTime() - charge.createdAt.getTime();
      if (error instanceof ProviderError && error.statusCode === 404 && !charge.pixCopyPaste && ageMs > 5 * 60_000) {
        return (await this.chargesService.apply(charge.txid, { type: 'cancelled' })) === 'applied' ? 'cancelled' : null;
      }
      throw error;
    }

    const payment = remote.payments[0];
    if (remote.status === 'COMPLETED' && payment) {
      const outcome = await this.chargesService.apply(charge.txid, { type: 'paid', ...payment });
      return outcome === 'applied' ? 'paid' : null;
    }
    if (remote.status === 'REMOVED') {
      return (await this.chargesService.apply(charge.txid, { type: 'cancelled' })) === 'applied' ? 'cancelled' : null;
    }
    if (charge.expiresAt <= now) {
      return (await this.chargesService.apply(charge.txid, { type: 'expired' })) === 'applied' ? 'expired' : null;
    }
    return null;
  }
}
