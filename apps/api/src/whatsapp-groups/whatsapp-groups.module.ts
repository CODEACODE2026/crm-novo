import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../common/prisma/prisma.module';
import { KiragoHttpClient } from '../whatsapp/kirago/kirago-http.client';
import { KiragoInstanceClient } from '../whatsapp/kirago/kirago-instance.client';
import { TokenEncryptionService } from '../whatsapp/security/token-encryption.service';
import { KiragoGroupsClient } from './kirago-groups.client';
import { WhatsAppGroupsController } from './whatsapp-groups.controller';
import { WhatsAppGroupsService } from './whatsapp-groups.service';
import { WhatsAppGroupMessagesService } from './whatsapp-group-messages.service';
import { WhatsAppGroupsRealtimeService } from './whatsapp-groups-realtime.service';
import { WhatsAppGroupsCleanupService } from './whatsapp-groups-cleanup.service';
import { WhatsAppGroupMediaCacheService } from './whatsapp-group-media-cache.service';
import { WhatsAppGroupSendService } from './whatsapp-group-send.service';
import { WhatsAppGroupAdminService } from './whatsapp-group-admin.service';
import { WhatsAppGroupConnectionScopeService } from './whatsapp-group-connection-scope.service';
import { WhatsAppGroupScopeEventsService } from './whatsapp-group-scope-events.service';
import { WhatsAppGroupIdentityResolverService } from './whatsapp-group-identity-resolver.service';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [WhatsAppGroupsController],
  providers: [
    KiragoHttpClient,
    KiragoInstanceClient,
    KiragoGroupsClient,
    TokenEncryptionService,
    WhatsAppGroupsService,
    WhatsAppGroupMessagesService,
    WhatsAppGroupsRealtimeService,
    WhatsAppGroupsCleanupService,
    WhatsAppGroupMediaCacheService,
    WhatsAppGroupSendService,
    WhatsAppGroupAdminService,
    WhatsAppGroupConnectionScopeService,
    WhatsAppGroupScopeEventsService,
    WhatsAppGroupIdentityResolverService,
  ],
  exports: [WhatsAppGroupMessagesService, WhatsAppGroupConnectionScopeService],
})
export class WhatsAppGroupsModule {}
