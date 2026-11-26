import { Inject, Injectable } from '@nestjs/common';
import { WhatsAppRecoveryDiagnosticCoordinationService } from './whatsapp-recovery-diagnostic-coordination.service';

@Injectable()
export class WhatsAppRecoveryDiagnosticAccessService {
  constructor(
    @Inject(WhatsAppRecoveryDiagnosticCoordinationService)
    private readonly coordination: WhatsAppRecoveryDiagnosticCoordinationService,
  ) {}

  consumeRateLimit(adminId: string) {
    return this.coordination.consumeRateLimit(adminId);
  }
}
