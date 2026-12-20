import { createHmac, randomUUID } from 'node:crypto';

import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FinanceService } from './finance.service';
import type {
  PaymentProviderTransaction,
  PixProviderCredentialAccess,
} from './payments/payment-provider';

const runDatabaseTests = process.env.RUN_DATABASE_TESTS === '1';

describe.skipIf(!runDatabaseTests)('PIX automatic recovery on PostgreSQL', () => {
  const prisma = new PrismaClient();
  const clientIds = new Set<string>();
  const planIds = new Set<string>();
  const categoryIds = new Set<string>();
  let credentialId = '';

  beforeAll(async () => {
    await prisma.$connect();
    const credential = await prisma.paymentProviderCredential.create({
      data: {
        provider: 'MERCADO_PAGO',
        environment: 'TEST',
        name: `PIX AUTO ${randomUUID()}`,
        tokenEncrypted: 'synthetic-token-never-sent',
        tokenLastFour: 'test',
        active: true,
        defaultForPix: false,
      },
    });
    credentialId = credential.id;
  });

  afterEach(async () => {
    const ids = [...clientIds];
    await prisma.paymentOrphanWebhookEvent.deleteMany({
      where: {
        OR: [{ paymentIntent: { receivable: { clientId: { in: ids } } } }, { credentialId }],
      },
    });
    await prisma.pixAutomaticRecoveryJob.deleteMany({
      where: {
        paymentIntent: {
          OR: [
            { receivable: { clientId: { in: ids } } },
            { paymentGroup: { clientId: { in: ids } } },
          ],
        },
      },
    });
    await prisma.paymentIntentRemoteEvent.deleteMany({
      where: {
        paymentIntent: {
          OR: [
            { receivable: { clientId: { in: ids } } },
            { paymentGroup: { clientId: { in: ids } } },
          ],
        },
      },
    });
    await prisma.receivableAuditEvent.deleteMany({
      where: { receivable: { clientId: { in: ids } } },
    });
    await prisma.clientEvent.deleteMany({ where: { clientId: { in: ids } } });
    await prisma.financialTransaction.deleteMany({ where: { clientId: { in: ids } } });
    await prisma.paymentIntent.deleteMany({
      where: {
        OR: [
          { receivable: { clientId: { in: ids } } },
          { paymentGroup: { clientId: { in: ids } } },
        ],
      },
    });
    await prisma.paymentGroupItem.deleteMany({
      where: { paymentGroup: { clientId: { in: ids } } },
    });
    await prisma.paymentGroup.deleteMany({ where: { clientId: { in: ids } } });
    await prisma.receivable.deleteMany({ where: { clientId: { in: ids } } });
    await prisma.clientReference.deleteMany({ where: { clientId: { in: ids } } });
    await prisma.client.deleteMany({ where: { id: { in: ids } } });
    await prisma.financialCategory.deleteMany({ where: { id: { in: [...categoryIds] } } });
    await prisma.plan.deleteMany({ where: { id: { in: [...planIds] } } });
    clientIds.clear();
    categoryIds.clear();
    planIds.clear();
  });

  afterAll(async () => {
    await prisma.paymentOrphanWebhookEvent.deleteMany({ where: { credentialId } });
    await prisma.paymentProviderCredential.delete({ where: { id: credentialId } });
    await prisma.$disconnect();
  });

  it('deduplicates an authenticated orphan and adopts it once across concurrent workers', async () => {
    const fixture = await createFixture('Orphan before confirmation', 'PENDENTE');
    const transaction = mercadoPagoTransaction(fixture, 'mp-orphan-1', 'WAITING_PAYMENT');
    const { service, provider } = createService(transaction);

    const payload = webhookPayload('mp-orphan-1');
    const metadata = webhookMetadata('mp-orphan-1', 'request-orphan-1');
    const signature = webhookSignature('mp-orphan-1', metadata.requestId);
    await service.processPaymentWebhook('MERCADO_PAGO', signature, undefined, payload, metadata);
    const duplicateMetadata = webhookMetadata('mp-orphan-1', 'request-orphan-duplicate');
    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      webhookSignature('mp-orphan-1', duplicateMetadata.requestId),
      undefined,
      payload,
      duplicateMetadata,
    );

    await expect(
      prisma.paymentOrphanWebhookEvent.count({ where: { providerTransactionId: 'mp-orphan-1' } }),
    ).resolves.toBe(1);
    await Promise.all([
      service.runPixUncertainRecoveryBatch('worker-a', 10),
      service.runPixUncertainRecoveryBatch('worker-b', 10),
    ]);

    await expect(
      prisma.paymentIntent.findUniqueOrThrow({ where: { id: fixture.intentId } }),
    ).resolves.toMatchObject({
      providerTransactionId: 'mp-orphan-1',
      remoteState: 'CONFIRMED',
      status: 'WAITING_PAYMENT',
    });
    await expect(
      prisma.pixAutomaticRecoveryJob.findUniqueOrThrow({
        where: { paymentIntentId: fixture.intentId },
      }),
    ).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(provider.createPix).not.toHaveBeenCalled();
  });

  it('recovers an expired lease after restart without repeating PIX creation', async () => {
    const fixture = await createFixture('Restart lease', 'PENDENTE');
    const transaction = mercadoPagoTransaction(fixture, 'mp-restart-1', 'WAITING_PAYMENT');
    const { service, provider } = createService(transaction);
    const metadata = webhookMetadata('mp-restart-1', 'request-restart-1');
    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      webhookSignature('mp-restart-1', metadata.requestId),
      undefined,
      webhookPayload('mp-restart-1'),
      metadata,
    );
    await prisma.paymentOrphanWebhookEvent.updateMany({
      where: { providerTransactionId: 'mp-restart-1' },
      data: {
        status: 'PROCESSING',
        leaseOwner: 'dead-worker',
        leaseExpiresAt: new Date(Date.now() - 1_000),
      },
    });

    await service.runPixUncertainRecoveryBatch('restarted-worker', 10);

    await expect(
      prisma.paymentOrphanWebhookEvent.findFirstOrThrow({
        where: { providerTransactionId: 'mp-restart-1' },
      }),
    ).resolves.toMatchObject({ status: 'COMPLETED', leaseOwner: null });
    expect(provider.createPix).not.toHaveBeenCalled();
  });

  it('blocks automatic correlation after credential identity changes', async () => {
    const fixture = await createFixture('Credential changed', 'PENDENTE');
    const transaction = mercadoPagoTransaction(fixture, 'mp-credential-1', 'WAITING_PAYMENT');
    const { service, credentials } = createService(transaction);
    const metadata = webhookMetadata('mp-credential-1', 'request-credential-1');
    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      webhookSignature('mp-credential-1', metadata.requestId),
      undefined,
      webhookPayload('mp-credential-1'),
      metadata,
    );
    credentials.resolvePixRecoveryAccess.mockResolvedValueOnce({
      ...access(),
      credentialFingerprint: 'sha256:rotated',
    });

    await service.runPixUncertainRecoveryBatch('worker-identity', 10);

    await expect(
      prisma.paymentOrphanWebhookEvent.findFirstOrThrow({
        where: { providerTransactionId: 'mp-credential-1' },
      }),
    ).resolves.toMatchObject({ status: 'NEEDS_REVIEW', lastErrorCode: 'WEBHOOK_IDENTITY_CHANGED' });
    await expect(
      prisma.paymentIntent.findUniqueOrThrow({ where: { id: fixture.intentId } }),
    ).resolves.toMatchObject({ providerTransactionId: null, remoteState: 'UNCERTAIN' });
  });

  it('preserves the existing Mercado Pago production liquidation block', async () => {
    const fixture = await createFixture('Production remains blocked', 'PENDENTE');
    const productionAccess = { ...access(), environment: 'PRODUCTION' as const };
    const transaction = {
      ...mercadoPagoTransaction(fixture, 'mp-production-1', 'WAITING_PAYMENT'),
      environment: 'PRODUCTION' as const,
      liveMode: true,
    };
    const { service, provider } = createService(transaction, productionAccess);
    await prisma.paymentOrphanWebhookEvent.create({
      data: {
        provider: 'MERCADO_PAGO',
        environment: 'PRODUCTION',
        credentialId,
        credentialFingerprint: productionAccess.credentialFingerprint,
        accountIdHash: productionAccess.accountIdHash!,
        requestId: 'request-production-1',
        providerTransactionId: 'mp-production-1',
        externalStatus: 'order.processed',
        eventKey: 'mercado-pago:order.processed',
        signatureDigest: 'a'.repeat(64),
        correlationFingerprint: 'b'.repeat(64),
        sanitizedSnapshot: { action: 'order.processed', liveMode: true, topic: 'order' },
      },
    });

    await service.runPixUncertainRecoveryBatch('worker-production', 10);

    await expect(
      prisma.paymentOrphanWebhookEvent.findFirstOrThrow({
        where: { providerTransactionId: 'mp-production-1' },
      }),
    ).resolves.toMatchObject({
      status: 'NEEDS_REVIEW',
      lastErrorCode: 'MERCADO_PAGO_PRODUCTION_AUTOMATIC_RECOVERY_BLOCKED',
    });
    expect(provider.getPixTransactionWithAccess).not.toHaveBeenCalled();
  });

  it('links an already-paid receivable as history without a second settlement or usable PIX', async () => {
    const fixture = await createFixture('Historical paid', 'PAGO');
    const transaction = mercadoPagoTransaction(fixture, 'mp-history-1', 'PAID');
    const { service } = createService(transaction);
    const metadata = webhookMetadata('mp-history-1', 'request-history-1');
    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      webhookSignature('mp-history-1', metadata.requestId),
      undefined,
      webhookPayload('mp-history-1'),
      metadata,
    );

    await service.runPixUncertainRecoveryBatch('worker-history', 10);

    await expect(
      prisma.paymentIntent.findUniqueOrThrow({ where: { id: fixture.intentId } }),
    ).resolves.toMatchObject({
      providerTransactionId: 'mp-history-1',
      remoteState: 'CONFIRMED',
      pixCopyPaste: null,
      qrCodeData: null,
    });
    await expect(
      prisma.financialTransaction.count({ where: { receivableId: fixture.receivableId } }),
    ).resolves.toBe(0);
  });

  it('recovers a grouped replacement without duplicating its receivables', async () => {
    const fixture = await createGroupedFixture();
    const transaction = mercadoPagoTransaction(fixture, 'mp-group-1', 'WAITING_PAYMENT', '60.00');
    const { service, provider } = createService(transaction);
    const metadata = webhookMetadata('mp-group-1', 'request-group-1');
    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      webhookSignature('mp-group-1', metadata.requestId),
      undefined,
      webhookPayload('mp-group-1'),
      metadata,
    );

    await service.runPixUncertainRecoveryBatch('worker-group', 10);

    await expect(
      prisma.paymentIntent.findUniqueOrThrow({ where: { id: fixture.intentId } }),
    ).resolves.toMatchObject({ status: 'WAITING_PAYMENT', remoteState: 'CONFIRMED' });
    await expect(
      prisma.paymentGroupItem.count({ where: { paymentGroupId: fixture.paymentGroupId } }),
    ).resolves.toBe(2);
    await expect(
      prisma.paymentIntent.count({ where: { paymentGroupId: fixture.paymentGroupId } }),
    ).resolves.toBe(2);
    expect(provider.createPix).not.toHaveBeenCalled();
  });

  function access(): PixProviderCredentialAccess {
    return {
      provider: 'MERCADO_PAGO',
      token: 'synthetic-token-never-sent',
      credentialId,
      environment: 'TEST',
      credentialFingerprint: `sha256:${credentialId}`,
      accountIdHash: `sha256:account:${credentialId}`,
      proofExpiresAt: new Date(Date.now() + 60 * 60_000),
    };
  }

  function createService(transaction: PaymentProviderTransaction, credentialAccess = access()) {
    const provider = {
      createPix: vi.fn(),
      getPixStatus: vi.fn(),
      getPixTransactionWithAccess: vi.fn().mockResolvedValue(transaction),
    };
    const credentials = {
      resolveWebhookAccess: vi.fn().mockResolvedValue({
        secret: 'test-webhook-secret',
        access: credentialAccess,
      }),
      resolvePixRecoveryAccess: vi.fn().mockResolvedValue(credentialAccess),
    };
    const config = {
      get: vi.fn((key: string) => (key === 'MERCADO_PAGO_ENVIRONMENT' ? 'TEST' : undefined)),
    };
    return {
      provider,
      credentials,
      service: new FinanceService(prisma as never, provider, credentials as never, config as never),
    };
  }

  function webhookPayload(transactionId: string) {
    return {
      action: 'order.processed',
      type: 'order',
      live_mode: false,
      data: { id: transactionId },
    };
  }

  function webhookMetadata(transactionId: string, requestId: string) {
    return { requestId, dataId: transactionId, topic: 'order' };
  }

  function webhookSignature(transactionId: string, requestId: string) {
    const timestamp = String(Date.now());
    const manifest = `id:${transactionId};request-id:${requestId};ts:${timestamp};`;
    return `ts=${timestamp},v1=${createHmac('sha256', 'test-webhook-secret').update(manifest).digest('hex')}`;
  }

  function mercadoPagoTransaction(
    fixture: { externalReference: string },
    providerTransactionId: string,
    status: 'WAITING_PAYMENT' | 'PAID',
    amount = '30.00',
  ): PaymentProviderTransaction {
    return {
      provider: 'MERCADO_PAGO',
      providerTransactionId,
      externalReference: fixture.externalReference,
      externalDepixId: `payment-${providerTransactionId}`,
      externalStatus:
        status === 'PAID' ? 'processed/accredited' : 'action_required/pending_waiting_payment',
      blockchainTxId: null,
      status,
      amount: new Prisma.Decimal(amount),
      pixCopyPaste: status === 'WAITING_PAYMENT' ? `PIX-${providerTransactionId}` : null,
      qrCodeData: null,
      expiresAt: status === 'WAITING_PAYMENT' ? new Date(Date.now() + 30 * 60_000) : null,
      paidAt: status === 'PAID' ? new Date() : null,
      failureCode: null,
      failureMessage: null,
      currency: 'BRL',
      environment: 'TEST',
      paymentMethodId: 'pix',
      paymentMethodType: 'bank_transfer',
      liveMode: false,
      paymentCount: 1,
      orderTotalAmount: new Prisma.Decimal(amount),
      orderTotalPaidAmount: status === 'PAID' ? new Prisma.Decimal(amount) : new Prisma.Decimal(0),
      countryCode: 'BRA',
      orderStatus: status === 'PAID' ? 'processed' : 'action_required',
      orderStatusDetail: status === 'PAID' ? 'accredited' : 'pending_waiting_payment',
      paymentStatus: status === 'PAID' ? 'processed' : 'pending',
      paymentStatusDetail: status === 'PAID' ? 'accredited' : 'pending_waiting_payment',
      providerCredentialId: credentialId,
      providerCredentialFingerprint: `sha256:${credentialId}`,
      providerAccountIdHash: `sha256:account:${credentialId}`,
      providerApplicationId: 'sandbox-application-1',
      environmentProofExpiresAt: new Date(Date.now() + 60 * 60_000),
      createdAt: new Date(),
      payerPhone: '5511999990000',
    };
  }

  async function createFixture(name: string, status: 'PENDENTE' | 'PAGO') {
    const base = await createReceivable(name, status);
    const externalReference = `pix-auto-${randomUUID()}`;
    const intent = await prisma.paymentIntent.create({
      data: {
        receivableId: base.receivableId,
        provider: 'MERCADO_PAGO',
        providerEnvironment: 'TEST',
        providerExternalReference: externalReference,
        providerCredentialId: credentialId,
        providerCredentialFingerprint: `sha256:${credentialId}`,
        providerAccountIdHash: `sha256:account:${credentialId}`,
        providerApplicationId: 'sandbox-application-1',
        status: 'CREATED',
        remoteState: 'UNCERTAIN',
        remoteUncertainAt: new Date(),
        amount: 30,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    await prisma.pixAutomaticRecoveryJob.create({
      data: { paymentIntentId: intent.id, provider: 'MERCADO_PAGO' },
    });
    return { ...base, intentId: intent.id, externalReference };
  }

  async function createGroupedFixture() {
    const first = await createReceivable('Grouped replacement', 'PENDENTE');
    const secondReceivable = await prisma.receivable.create({
      data: {
        clientId: first.clientId,
        purpose: 'MANUAL_CHARGE',
        description: 'PIX grouped second',
        amount: 30,
        dueDate: new Date(),
        status: 'PENDENTE',
        payerName: 'Grouped replacement',
        payerPhone: '(11) 99999-0000',
        payerPhoneNormalized: '5511999990000',
        financialCategoryId: first.categoryId,
        manualChargeIdempotencyKey: `pix-grouped-${randomUUID()}`,
      },
    });
    const group = await prisma.paymentGroup.create({
      data: {
        clientId: first.clientId,
        status: 'CREATED',
        totalAmount: 60,
        items: {
          create: [
            { receivableId: first.receivableId, amount: 30 },
            { receivableId: secondReceivable.id, amount: 30 },
          ],
        },
      },
    });
    await prisma.paymentIntent.create({
      data: {
        paymentGroupId: group.id,
        provider: 'MERCADO_PAGO',
        status: 'SUPERSEDED',
        amount: 60,
        providerTransactionId: `old-${randomUUID()}`,
      },
    });
    const externalReference = `pix-group-${randomUUID()}`;
    const intent = await prisma.paymentIntent.create({
      data: {
        paymentGroupId: group.id,
        provider: 'MERCADO_PAGO',
        providerEnvironment: 'TEST',
        providerExternalReference: externalReference,
        providerCredentialId: credentialId,
        providerCredentialFingerprint: `sha256:${credentialId}`,
        providerAccountIdHash: `sha256:account:${credentialId}`,
        providerApplicationId: 'sandbox-application-1',
        status: 'CREATED',
        remoteState: 'UNCERTAIN',
        remoteUncertainAt: new Date(),
        amount: 60,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    await prisma.pixAutomaticRecoveryJob.create({
      data: { paymentIntentId: intent.id, provider: 'MERCADO_PAGO' },
    });
    return {
      clientId: first.clientId,
      receivableId: first.receivableId,
      paymentGroupId: group.id,
      intentId: intent.id,
      externalReference,
    };
  }

  async function createReceivable(name: string, status: 'PENDENTE' | 'PAGO') {
    const suffix = randomUUID();
    const plan = await prisma.plan.create({
      data: { name: `PIX AUTO ${suffix}`, durationMonths: 1, defaultValue: 30 },
    });
    planIds.add(plan.id);
    const category = await prisma.financialCategory.create({
      data: { name: `PIX AUTO ${suffix}`, type: 'ENTRADA' },
    });
    categoryIds.add(category.id);
    const client = await prisma.client.create({
      data: {
        name,
        phone: '(11) 99999-0000',
        phoneNormalized: '5511999990000',
        phoneE164: '+5511999990000',
        reference: `PIX-AUTO-${suffix}`,
        planId: plan.id,
        recurringValue: 30,
        dueDate: new Date(),
        billingAnchorDay: 20,
        billingNoticeDays: 3,
      },
    });
    clientIds.add(client.id);
    const receivable = await prisma.receivable.create({
      data: {
        clientId: client.id,
        purpose: 'MANUAL_CHARGE',
        description: `PIX auto ${name}`,
        amount: 30,
        dueDate: new Date(),
        status,
        paidAt: status === 'PAGO' ? new Date() : null,
        payerName: name,
        payerPhone: client.phone,
        payerPhoneNormalized: client.phoneNormalized,
        financialCategoryId: category.id,
        manualChargeIdempotencyKey: `pix-auto-${suffix}`,
      },
    });
    return {
      clientId: client.id,
      receivableId: receivable.id,
      categoryId: category.id,
    };
  }
});
