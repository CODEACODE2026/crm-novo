import { Body, Controller, Inject, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminGuard } from '../auth/admin.guard';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { EvaluateWhatsAppRecoveryDiagnosticDto } from './dto/evaluate-whatsapp-recovery-diagnostic.dto';
import {
  WhatsAppRecoveryDiagnosticEnabledGuard,
  WhatsAppRecoveryDiagnosticRateLimitGuard,
} from './whatsapp-recovery-diagnostic.guards';
import { WhatsAppRecoveryDiagnosticService } from './whatsapp-recovery-diagnostic.service';

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

@Controller('whatsapp/recovery-diagnostics')
@UseGuards(
  JwtAuthGuard,
  AdminGuard,
  WhatsAppRecoveryDiagnosticEnabledGuard,
  WhatsAppRecoveryDiagnosticRateLimitGuard,
)
export class WhatsAppRecoveryDiagnosticController {
  constructor(
    @Inject(WhatsAppRecoveryDiagnosticService)
    private readonly diagnostic: WhatsAppRecoveryDiagnosticService,
  ) {}

  @Post('evaluate')
  evaluate(
    @Req() request: AuthenticatedRequest,
    @Body() dto: EvaluateWhatsAppRecoveryDiagnosticDto,
  ) {
    return this.diagnostic.evaluate(dto, request.user.id);
  }
}
