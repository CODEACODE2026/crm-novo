import { createHmac, randomUUID } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FinanceService } from './finance.service';
import type { PaymentProviderTransaction } from './payments/payment-provider';

const runDatabaseTests = process.env.RUN_DATABASE_TESTS === '1';

describe.skipIf(!runDatabaseTests)('PIX uncertain recovery on PostgreSQL', () => {
  const prisma = new PrismaClient();
  const createdClientIds = new Set<string>();
  const createdUserIds = new Set<string>();
  const createdPlanIds = new Set<string>();
  const createdCategoryIds = new Set<string>();
  let credentialId = '';
  let actorUserId = '';

  beforeAll(async () => {
    await prisma.$connect();
    const actor = await prisma.user.create({
      data: {
        name: 'PIX RECOVERY actor',
        email: `pix-recovery-${randomUUID()}@example.test`,
        passwordHash: 'not-used-by-test',
      },
    });
    actorUserId = actor.id;
    createdUserIds.add(actor.id);
    const credential = await prisma.paymentProviderCredential.create({
      data: {
        provider: 'FASTFLOW',
        environment: 'PRODUCTION',
        name: `PIX RECOVERY ${randomUUID()}`,
        tokenEncrypted: 'synthetic-token-never-sent',
        tokenLastFour: 'test',
        active: true,
        defaultForPix: false,
      },
    });
    credentialId = credential.id;
  });

  afterEach(async () => {
    const clientIds = [...createdClientIds];
    await prisma.paymentIntentRecoveryReview.deleteMany({
      where: { paymentIntent: { receivable: { clientId: { in: clientIds } } } },
    });
    await prisma.paymentIntentRemoteEvent.deleteMany({
      where: { paymentIntent: { receivable: { clientId: { in: clientIds } } } },
    });
    await prisma.paymentWebhookEvent.deleteMany({
      where: { paymentIntent: { receivable: { clientId: { in: clientIds } } } },
    });
    await prisma.messageDispatch.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.receivableAuditEvent.deleteMany({
      where: { receivable: { clientId: { in: clientIds } } },
    });
    await prisma.clientEvent.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.financialTransaction.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.paymentIntent.deleteMany({
      where: { receivable: { clientId: { in: clientIds } } },
    });
    await prisma.receivable.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.clientReference.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
    await prisma.financialCategory.deleteMany({ where: { id: { in: [...createdCategoryIds] } } });
    await prisma.plan.deleteMany({ where: { id: { in: [...createdPlanIds] } } });
    createdClientIds.clear();
    createdPlanIds.clear();
    createdCategoryIds.clear();
  });

  afterAll(async () => {
    await prisma.paymentProviderCredential.delete({ where: { id: credentialId } });
    await prisma.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
    await prisma.$disconnect();
  });

  it.each(['Paulo', 'Malael', 'Thayssa', 'MAIQUISON'])(
    'adopts %s legacy MOCK reservation as immutable history only',
    async (name) => {
      const fixture = await createFixture(name, 'PAGO');
      const providerTransactionId = name === 'MAIQUISON' ? '193023' : `history-${name}`;
      const transaction = providerTransaction(providerTransactionId, 'WAITING_PAYMENT');
      const { service, provider } = createService(transaction);

      const preview = await service.previewUncertainPixRecovery(
        fixture.intentId,
        { provider: 'FASTFLOW', providerTransactionId, credentialId },
        actorUserId,
      );
      const [first, second] = await Promise.all([
        service.confirmUncertainPixRecovery(
          fixture.intentId,
          { reviewId: preview.reviewId, justification: 'Vinculo historico validado pelo admin.' },
          actorUserId,
        ),
        service.confirmUncertainPixRecovery(
          fixture.intentId,
          {
            reviewId: preview.reviewId,
            justification: 'Confirmacao concorrente do mesmo vinculo.',
          },
          actorUserId,
        ),
      ]);

      expect(provider.createPix).not.toHaveBeenCalled();
      expect(first).toMatchObject({ recoveryMode: 'HISTORICAL_ONLY', pixCopyPaste: null });
      expect(second).toMatchObject({ recoveryMode: 'HISTORICAL_ONLY', pixCopyPaste: null });
      await expect(
        prisma.financialTransaction.count({ where: { receivableId: fixture.receivableId } }),
      ).resolves.toBe(0);
      await expect(
        prisma.paymentIntentRecoveryReview.count({
          where: { paymentIntentId: fixture.intentId, status: 'ADOPTED' },
        }),
      ).resolves.toBe(1);
      await expect(
        prisma.receivable.findUniqueOrThrow({ where: { id: fixture.receivableId } }),
      ).resolves.toMatchObject({ status: 'PAGO' });
    },
  );

  it('settles a late paid result once and keeps a simultaneous webhook idempotent', async () => {
    const fixture = await createFixture('Pagamento tardio', 'PENDENTE');
    const waiting = providerTransaction('late-paid-1', 'WAITING_PAYMENT');
    const paid = providerTransaction('late-paid-1', 'PAID');
    const { service } = createService(waiting);
    const preview = await service.previewUncertainPixRecovery(
      fixture.intentId,
      { provider: 'FASTFLOW', providerTransactionId: 'late-paid-1', credentialId },
      actorUserId,
    );
    await service.confirmUncertainPixRecovery(
      fixture.intentId,
      { reviewId: preview.reviewId, justification: 'Cobrança pendente comprovada e adotada.' },
      actorUserId,
    );

    const payload = {
      event: 'transaction.paid',
      transaction_id: 'late-paid-1',
      status: 'paid',
      payment_provider: 'fastflow',
      paid_at: paid.paidAt?.toISOString(),
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const signature = `sha256=${createHmac('sha256', 'test-webhook-secret').update(raw).digest('hex')}`;
    await Promise.all([
      service.processPaymentWebhook('FASTFLOW', signature, raw, payload),
      service.processPaymentWebhook('FASTFLOW', signature, raw, payload),
    ]);

    await expect(
      prisma.financialTransaction.count({ where: { receivableId: fixture.receivableId } }),
    ).resolves.toBe(1);
    await expect(
      prisma.receivable.findUniqueOrThrow({ where: { id: fixture.receivableId } }),
    ).resolves.toMatchObject({ status: 'PAGO' });
    await expect(
      prisma.paymentIntent.findUniqueOrThrow({ where: { id: fixture.intentId } }),
    ).resolves.toMatchObject({ status: 'PAID', providerTransactionId: 'late-paid-1' });
  });

  it('blocks adoption when the transaction already belongs to another receivable', async () => {
    const fixture = await createFixture('Origem', 'PAGO');
    const other = await createFixture('Destino indevido', 'PAGO');
    await prisma.paymentIntent.update({
      where: { id: other.intentId },
      data: { provider: 'FASTFLOW', providerTransactionId: 'linked-elsewhere' },
    });
    const { service } = createService(providerTransaction('linked-elsewhere'));

    const preview = await service.previewUncertainPixRecovery(
      fixture.intentId,
      { provider: 'FASTFLOW', providerTransactionId: 'linked-elsewhere', credentialId },
      actorUserId,
    );
    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(
      expect.objectContaining({ code: 'TRANSACTION_ALREADY_LINKED' }),
    );
  });

  it('revalidates the credential identity and releases a proven terminal reservation', async () => {
    const fixture = await createFixture('Terminal', 'PENDENTE');
    const terminal = providerTransaction('terminal-1', 'EXPIRED');
    const { service, credentials } = createService(terminal);
    const preview = await service.previewUncertainPixRecovery(
      fixture.intentId,
      { provider: 'FASTFLOW', providerTransactionId: 'terminal-1', credentialId },
      actorUserId,
    );
    credentials.resolvePixRecoveryAccess.mockResolvedValueOnce({
      provider: 'FASTFLOW',
      token: 'rotated-token',
      credentialId,
      environment: 'PRODUCTION',
      credentialFingerprint: 'sha256:rotated',
      accountIdHash: 'sha256:account:rotated',
      proofExpiresAt: null,
    });
    await expect(
      service.confirmUncertainPixRecovery(
        fixture.intentId,
        { reviewId: preview.reviewId, justification: 'Tentativa com identidade alterada.' },
        actorUserId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const second = await service.previewUncertainPixRecovery(
      fixture.intentId,
      { provider: 'FASTFLOW', providerTransactionId: 'terminal-1', credentialId },
      actorUserId,
    );
    const adopted = await service.confirmUncertainPixRecovery(
      fixture.intentId,
      { reviewId: second.reviewId, justification: 'Estado terminal comprovado pelo provider.' },
      actorUserId,
    );
    expect(adopted).toMatchObject({ status: 'EXPIRED', pixCopyPaste: null, qrCodeData: null });
    await expect(
      prisma.receivable.findUniqueOrThrow({ where: { id: fixture.receivableId } }),
    ).resolves.toMatchObject({ status: 'PENDENTE' });
  });

  function providerTransaction(
    providerTransactionId: string,
    status: 'WAITING_PAYMENT' | 'PAID' | 'EXPIRED' = 'WAITING_PAYMENT',
  ): PaymentProviderTransaction {
    return {
      provider: 'FASTFLOW',
      providerTransactionId,
      externalStatus: status === 'PAID' ? 'paid' : status === 'EXPIRED' ? 'expired' : 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status,
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: status === 'WAITING_PAYMENT' ? `PIX-${providerTransactionId}` : null,
      qrCodeData: null,
      expiresAt: status === 'WAITING_PAYMENT' ? new Date(Date.now() + 30 * 60_000) : null,
      paidAt: status === 'PAID' ? new Date() : null,
      failureCode: status === 'EXPIRED' ? 'EXPIRED' : null,
      failureMessage: null,
      externalReference: null,
      environment: 'PRODUCTION',
      providerCredentialId: credentialId,
      providerCredentialFingerprint: `sha256:${credentialId}`,
      providerAccountIdHash: `sha256:account:${credentialId}`,
      createdAt: new Date(),
      payerPhone: null,
    };
  }

  function createService(transaction: PaymentProviderTransaction) {
    const provider = {
      createPix: vi.fn(),
      getPixStatus: vi.fn().mockResolvedValue(transaction),
      getPixTransactionWithAccess: vi.fn().mockResolvedValue(transaction),
    };
    const credentials = {
      resolveWebhookAccess: vi.fn().mockResolvedValue({
        secret: 'test-webhook-secret',
        access: {
          provider: 'FASTFLOW',
          token: 'synthetic-token-never-sent',
          credentialId,
          environment: 'PRODUCTION',
          credentialFingerprint: `sha256:${credentialId}`,
          accountIdHash: `sha256:account:${credentialId}`,
          proofExpiresAt: null,
        },
      }),
      resolvePixRecoveryAccess: vi.fn().mockResolvedValue({
        provider: 'FASTFLOW',
        token: 'synthetic-token-never-sent',
        credentialId,
        environment: 'PRODUCTION',
        credentialFingerprint: `sha256:${credentialId}`,
        accountIdHash: `sha256:account:${credentialId}`,
        proofExpiresAt: null,
      }),
    };
    return {
      provider,
      credentials,
      service: new FinanceService(
        prisma as never,
        provider,
        credentials as never,
        { get: vi.fn().mockReturnValue(undefined) } as never,
      ),
    };
  }

  async function createFixture(name: string, status: 'PAGO' | 'PENDENTE') {
    const suffix = randomUUID();
    const plan = await prisma.plan.create({
      data: { name: `PIX RECOVERY ${suffix}`, durationMonths: 1, defaultValue: 30 },
    });
    createdPlanIds.add(plan.id);
    const category = await prisma.financialCategory.create({
      data: { name: `PIX RECOVERY ${suffix}`, type: 'ENTRADA' },
    });
    createdCategoryIds.add(category.id);
    const client = await prisma.client.create({
      data: {
        name,
        phone: '(11) 99999-0000',
        phoneNormalized: '5511999990000',
        phoneE164: '+5511999990000',
        reference: `PIX-RECOVERY-${suffix}`,
        planId: plan.id,
        recurringValue: 30,
        dueDate: new Date(),
        billingAnchorDay: 20,
        billingNoticeDays: 3,
      },
    });
    createdClientIds.add(client.id);
    const receivable = await prisma.receivable.create({
      data: {
        clientId: client.id,
        purpose: 'MANUAL_CHARGE',
        description: `PIX incerto ${name}`,
        amount: 30,
        dueDate: new Date(),
        status,
        paidAt: status === 'PAGO' ? new Date() : null,
        payerName: name,
        payerPhone: client.phone,
        payerPhoneNormalized: client.phoneNormalized,
        financialCategoryId: category.id,
        manualChargeIdempotencyKey: `pix-recovery-${suffix}`,
      },
    });
    const intent = await prisma.paymentIntent.create({
      data: {
        receivableId: receivable.id,
        provider: 'MOCK',
        status: 'CREATED',
        amount: 30,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    return { clientId: client.id, receivableId: receivable.id, intentId: intent.id };
  }
});
