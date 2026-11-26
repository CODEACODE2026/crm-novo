import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { WhatsAppRecoveryDiagnosticAccessService } from './whatsapp-recovery-diagnostic-access.service';

type AuthenticatedRequest = Request & { user?: AuthenticatedUser };

@Injectable()
export class WhatsAppRecoveryDiagnosticEnabledGuard implements CanActivate {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  canActivate() {
    if (
      this.config.get<string>('WHATSAPP_RECOVERY_DIAGNOSTIC_ENABLED') !== 'true'
    ) {
      throw new NotFoundException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_DISABLED',
        message: 'Recurso nao encontrado.',
      });
    }
    return true;
  }
}

@Injectable()
export class WhatsAppRecoveryDiagnosticRateLimitGuard implements CanActivate {
  constructor(
    @Inject(WhatsAppRecoveryDiagnosticAccessService)
    private readonly access: WhatsAppRecoveryDiagnosticAccessService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const adminId = request.user?.id;
    if (!adminId) throw new UnauthorizedException();
    await this.access.consumeRateLimit(adminId);
    return true;
  }
}
