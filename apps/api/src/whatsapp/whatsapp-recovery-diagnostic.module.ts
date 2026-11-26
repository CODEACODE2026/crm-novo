import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../common/prisma/prisma.module';
import { WhatsAppRecoveryDiagnosticAccessService } from './whatsapp-recovery-diagnostic-access.service';
import { WhatsAppRecoveryDiagnosticCoordinationService } from './whatsapp-recovery-diagnostic-coordination.service';
import { WhatsAppRecoveryDiagnosticController } from './whatsapp-recovery-diagnostic.controller';
import {
  WhatsAppRecoveryDiagnosticEnabledGuard,
  WhatsAppRecoveryDiagnosticRateLimitGuard,
} from './whatsapp-recovery-diagnostic.guards';
import { WhatsAppRecoveryDiagnosticService } from './whatsapp-recovery-diagnostic.service';
import { WhatsAppRecoveryEligibilityService } from './whatsapp-recovery-eligibility.service';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [WhatsAppRecoveryDiagnosticController],
  providers: [
    WhatsAppRecoveryEligibilityService,
    WhatsAppRecoveryDiagnosticService,
    WhatsAppRecoveryDiagnosticCoordinationService,
    WhatsAppRecoveryDiagnosticAccessService,
    WhatsAppRecoveryDiagnosticEnabledGuard,
    WhatsAppRecoveryDiagnosticRateLimitGuard,
  ],
})
export class WhatsAppRecoveryDiagnosticModule {}
