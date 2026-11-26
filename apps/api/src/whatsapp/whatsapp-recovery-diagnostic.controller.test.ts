import {
  ExecutionContext,
  NotFoundException,
  RequestMethod,
  UnauthorizedException,
} from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WhatsAppRecoveryDiagnosticController } from './whatsapp-recovery-diagnostic.controller';
import {
  WhatsAppRecoveryDiagnosticEnabledGuard,
  WhatsAppRecoveryDiagnosticRateLimitGuard,
} from './whatsapp-recovery-diagnostic.guards';

const adminId = '11111111-1111-4111-8111-111111111111';
const dto = {
  targetConnectionId: '22222222-2222-4222-8222-222222222222',
  predecessorConversationIds: ['33333333-3333-4333-8333-333333333333'],
  comparisonMode: 'CANONICAL_ONLY' as const,
};

function executionContext(user?: { id: string; role: 'ADMIN' }) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as ExecutionContext;
}

describe('WhatsAppRecoveryDiagnosticController contract', () => {
  it('exposes only the POST diagnostic evaluation route behind JWT and ADMIN', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, WhatsAppRecoveryDiagnosticController),
    ).toBe('whatsapp/recovery-diagnostics');
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        // eslint-disable-next-line @typescript-eslint/unbound-method
        WhatsAppRecoveryDiagnosticController.prototype.evaluate,
      ),
    ).toBe('evaluate');
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        // eslint-disable-next-line @typescript-eslint/unbound-method
        WhatsAppRecoveryDiagnosticController.prototype.evaluate,
      ),
    ).toBe(RequestMethod.POST);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, WhatsAppRecoveryDiagnosticController),
    ).toEqual([
      JwtAuthGuard,
      AdminGuard,
      WhatsAppRecoveryDiagnosticEnabledGuard,
      WhatsAppRecoveryDiagnosticRateLimitGuard,
    ]);
  });

  it('delegates with the authenticated admin identity', async () => {
    const diagnostic = {
      evaluate: vi.fn().mockResolvedValue({ notAuthorization: true }),
    };
    const controller = new WhatsAppRecoveryDiagnosticController(
      diagnostic as never,
    );

    await expect(
      controller.evaluate({ user: { id: adminId } } as never, dto),
    ).resolves.toEqual({ notAuthorization: true });
    expect(diagnostic.evaluate).toHaveBeenCalledWith(dto, adminId);
  });
});

describe('WhatsApp recovery diagnostic route guards', () => {
  it('fails closed while the opt-in flag is disabled', () => {
    const disabled = new WhatsAppRecoveryDiagnosticEnabledGuard({
      get: vi.fn().mockReturnValue('false'),
    } as never);
    const absent = new WhatsAppRecoveryDiagnosticEnabledGuard({
      get: vi.fn().mockReturnValue(undefined),
    } as never);

    expect(() => disabled.canActivate()).toThrow(NotFoundException);
    expect(() => absent.canActivate()).toThrow(NotFoundException);
  });

  it('requires an authenticated administrator before shared rate limiting', async () => {
    const consumeRateLimit = vi.fn().mockResolvedValue(undefined);
    const guard = new WhatsAppRecoveryDiagnosticRateLimitGuard({
      consumeRateLimit,
    } as never);

    await expect(guard.canActivate(executionContext())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(consumeRateLimit).not.toHaveBeenCalled();
    await expect(
      guard.canActivate(executionContext({ id: adminId, role: 'ADMIN' })),
    ).resolves.toBe(true);
    expect(consumeRateLimit).toHaveBeenCalledWith(adminId);
  });

  it('propagates a shared limiter rejection', async () => {
    const rejection = Object.assign(new Error('limited'), { status: 429 });
    const guard = new WhatsAppRecoveryDiagnosticRateLimitGuard({
      consumeRateLimit: vi.fn().mockRejectedValue(rejection),
    } as never);

    await expect(
      guard.canActivate(executionContext({ id: adminId, role: 'ADMIN' })),
    ).rejects.toMatchObject({ status: 429 });
  });
});
