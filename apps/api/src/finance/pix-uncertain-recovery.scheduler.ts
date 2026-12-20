import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { isSchedulerEnabled } from '../config/security';
import { FinanceService } from './finance.service';

@Injectable()
export class PixUncertainRecoveryScheduler implements OnModuleInit, OnModuleDestroy {
  private interval: NodeJS.Timeout | null = null;
  private running = false;
  private readonly workerId = `pix-recovery:${process.pid}:${randomUUID()}`;

  constructor(
    @Inject(FinanceService) private readonly financeService: FinanceService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (!isSchedulerEnabled(this.config.get<string>('PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED'))) {
      return;
    }

    const intervalMs = this.configuredInteger(
      'PIX_UNCERTAIN_RECOVERY_INTERVAL_MS',
      60_000,
      30_000,
      3_600_000,
    );
    void this.tick();
    this.interval = setInterval(() => void this.tick(), intervalMs);
  }

  onModuleDestroy() {
    if (this.interval) clearInterval(this.interval);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const batchSize = this.configuredInteger('PIX_UNCERTAIN_RECOVERY_BATCH_SIZE', 10, 1, 100);
      await this.financeService.runPixUncertainRecoveryBatch(this.workerId, batchSize);
    } finally {
      this.running = false;
    }
  }

  private configuredInteger(key: string, fallback: number, minimum: number, maximum: number) {
    const value = Number(this.config.get<string>(key));
    return Number.isInteger(value) && value >= minimum && value <= maximum ? value : fallback;
  }
}
