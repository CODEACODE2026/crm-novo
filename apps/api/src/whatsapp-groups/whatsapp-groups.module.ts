import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../common/prisma/prisma.module';
import { KiragoHttpClient } from '../whatsapp/kirago/kirago-http.client';
import { TokenEncryptionService } from '../whatsapp/security/token-encryption.service';
import { KiragoGroupsClient } from './kirago-groups.client';
import { WhatsAppGroupsController } from './whatsapp-groups.controller';
import { WhatsAppGroupsService } from './whatsapp-groups.service';
import { WhatsAppGroupMessagesService } from './whatsapp-group-messages.service';
import { WhatsAppGroupsRealtimeService } from './whatsapp-groups-realtime.service';
import { WhatsAppGroupsCleanupService } from './whatsapp-groups-cleanup.service';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [WhatsAppGroupsController],
  providers: [
    KiragoHttpClient,
    KiragoGroupsClient,
    TokenEncryptionService,
    WhatsAppGroupsService,
    WhatsAppGroupMessagesService,
    WhatsAppGroupsRealtimeService,
    WhatsAppGroupsCleanupService,
  ],
  exports: [WhatsAppGroupMessagesService],
})
export class WhatsAppGroupsModule {}
