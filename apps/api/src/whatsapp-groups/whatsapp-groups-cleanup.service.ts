import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WhatsAppGroupMessagesService } from './whatsapp-group-messages.service';

@Injectable()
export class WhatsAppGroupsCleanupService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(WhatsAppGroupMessagesService) private readonly messages: WhatsAppGroupMessagesService,
  ) {}
  onModuleInit() {
    if (this.config.get<string>('WHATSAPP_GROUPS_CLEANUP_ENABLED') !== 'true') return;
    const interval = Number(
      this.config.get<string>('WHATSAPP_GROUPS_CLEANUP_INTERVAL_MS') ?? '300000',
    );
    this.timer = setInterval(() => void this.drain(), interval);
    this.timer.unref?.();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  private async drain() {
    for (let batch = 0; batch < 10; batch += 1) {
      if ((await this.messages.cleanupExpiredBatch()) < 500) break;
    }
  }
}
