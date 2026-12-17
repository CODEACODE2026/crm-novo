import { GUARDS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ManualChargePayerType } from './dto/create-manual-charge.dto';
import { FinanceController } from './finance.controller';

describe('FinanceController', () => {
  it('keeps finance endpoints behind the admin auth guards', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, FinanceController) as unknown;

    expect(guards).toEqual([JwtAuthGuard, AdminGuard]);
  });

  it('resolves PIX copy through the read-only finance service method', async () => {
    const financeService = {
      resolvePaymentIntentPixCopy: vi.fn().mockResolvedValue({
        available: true,
        pixCopyPaste: 'PIX-COPY',
        status: 'WAITING_PAYMENT',
        expiresAt: '2099-10-10T00:30:00.000Z',
        isExpired: false,
      }),
    };
    const controller = new FinanceController(financeService as never, {} as never);

    await expect(controller.resolvePaymentIntentPixCopy('intent-1')).resolves.toMatchObject({
      available: true,
      pixCopyPaste: 'PIX-COPY',
    });
    expect(financeService.resolvePaymentIntentPixCopy).toHaveBeenCalledWith('intent-1');
  });

  it('marks only authenticated controller PIX mutations as manually authorized', async () => {
    const financeService = {
      createReceivablePix: vi.fn().mockResolvedValue(undefined),
      replaceReceivablePix: vi.fn().mockResolvedValue(undefined),
      createReceivablesPix: vi.fn().mockResolvedValue(undefined),
      replaceReceivablesPix: vi.fn().mockResolvedValue(undefined),
    };
    const controller = new FinanceController(financeService as never, {} as never);
    const request = { user: { id: 'user-1' } } as never;

    await controller.createReceivablePix('receivable-1', {}, request);
    await controller.replaceReceivablePix(
      'receivable-1',
      {
        provider: 'FASTFLOW',
        expectedCurrentIntentId: 'intent-1',
        idempotencyKey: 'replace-1',
      },
      request,
    );
    await controller.createReceivablesPix({ receivableIds: ['receivable-1'] }, request);
    await controller.replaceReceivablesPix(
      {
        receivableIds: ['receivable-1'],
        provider: 'FASTFLOW',
        expectedCurrentIntentId: 'intent-1',
        idempotencyKey: 'group-replace-1',
      },
      request,
    );

    expect(financeService.createReceivablePix).toHaveBeenCalledWith(
      'receivable-1',
      'user-1',
      {},
      { allowInternationalManual: true },
    );
    expect(financeService.replaceReceivablePix).toHaveBeenCalledWith(
      'receivable-1',
      expect.any(Object),
      'user-1',
      { allowInternationalManual: true },
    );
    expect(financeService.createReceivablesPix).toHaveBeenCalledWith(
      { receivableIds: ['receivable-1'] },
      'user-1',
      { allowInternationalManual: true },
    );
    expect(financeService.replaceReceivablesPix).toHaveBeenCalledWith(
      expect.any(Object),
      'user-1',
      { allowInternationalManual: true },
    );
  });

  it('binds conversation attempt lifecycle mutations to the authenticated operator', async () => {
    const financeService = {
      beginManualChargeConversationAttempt: vi.fn().mockResolvedValue(undefined),
      createConversationManualCharge: vi.fn().mockResolvedValue(undefined),
      authorizeNextManualChargeConversationAttempt: vi.fn().mockResolvedValue(undefined),
      discardManualChargeConversationDraft: vi.fn().mockResolvedValue(undefined),
      authorizeIdenticalManualChargeConversationAttempt: vi.fn().mockResolvedValue(undefined),
    };
    const controller = new FinanceController(financeService as never, {} as never);
    const request = { user: { id: 'operator-1' } } as never;
    const charge = {
      amount: 50,
      categoryId: '64ed34ff-2726-4a26-86e9-9ed24ef8caa1',
      description: 'Cobranca da conversa',
      dueDate: '2026-12-16',
      payerType: ManualChargePayerType.REGISTERED_CLIENT,
      clientId: 'ac18cedd-f08a-4e42-8fac-a9369e2c719d',
    };

    await controller.beginManualChargeConversationAttempt(
      { conversationId: '8ffb582e-f78b-4eb6-ac6f-0e5bccb9b751' },
      request,
    );
    await controller.createConversationManualCharge('attempt-1', charge, request);
    await controller.authorizeNextManualChargeConversationAttempt(
      'attempt-1',
      { confirmed: true, justification: 'Venda distinta confirmada pelo operador.' },
      request,
    );
    await controller.discardManualChargeConversationDraft(
      'attempt-2',
      { confirmed: true, justification: 'Rascunho vazio descartado pelo operador.' },
      request,
    );
    await controller.authorizeIdenticalManualChargeConversationAttempt(
      'attempt-3',
      { confirmed: true, justification: 'Nova venda identica confirmada pelo operador.' },
      request,
    );

    expect(financeService.beginManualChargeConversationAttempt).toHaveBeenCalledWith(
      { conversationId: '8ffb582e-f78b-4eb6-ac6f-0e5bccb9b751' },
      'operator-1',
    );
    expect(financeService.createConversationManualCharge).toHaveBeenCalledWith(
      'attempt-1',
      charge,
      'operator-1',
    );
    expect(financeService.authorizeNextManualChargeConversationAttempt).toHaveBeenCalledWith(
      'attempt-1',
      expect.any(Object),
      'operator-1',
    );
    expect(financeService.discardManualChargeConversationDraft).toHaveBeenCalledWith(
      'attempt-2',
      expect.any(Object),
      'operator-1',
    );
    expect(financeService.authorizeIdenticalManualChargeConversationAttempt).toHaveBeenCalledWith(
      'attempt-3',
      expect.any(Object),
      'operator-1',
    );
  });
});
