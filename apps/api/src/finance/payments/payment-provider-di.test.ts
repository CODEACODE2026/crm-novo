import { BadRequestException, Module, NotFoundException } from '@nestjs/common';
import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { PaymentProviderCode, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../common/prisma/prisma.service';
import { FinanceService } from '../finance.service';
import { FastDepixApiClient } from './fastdepix-api.client';
import {
  FastFlowPaymentProvider,
  FastPayPaymentProvider,
  FastPixPaymentProvider,
} from './fastdepix-payment.provider';
import { MockPaymentProvider } from './mock-payment.provider';
import { MercadoPagoApiClient } from './mercado-pago-api.client';
import { MercadoPagoPaymentProvider } from './mercado-pago-payment.provider';
import { PAYMENT_PROVIDER } from './payment-provider';
import { PaymentProviderCredentialsService } from './payment-provider-credentials.service';
import { PaymentProviderRegistryService } from './payment-provider-registry.service';
import { TokenEncryptionService } from '../../whatsapp/security/token-encryption.service';

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */

const fixedNow = new Date('2026-09-24T00:00:00.000Z');
let configuredProvider: Extract<
  PaymentProviderCode,
  'FASTFLOW' | 'FASTPIX' | 'FASTPAY' | 'MERCADO_PAGO'
> = 'FASTFLOW';
let credentialActive = true;

const apiClient = {
  createTransaction: vi.fn(),
  getTransaction: vi.fn(),
  cancelTransaction: vi.fn(),
  authMe: vi.fn(),
  registerWebhook: vi.fn(),
  listWebhooks: vi.fn(),
};

const mercadoPagoApiClient = {
  createOrder: vi.fn(),
  getOrder: vi.fn(),
  getCurrentUser: vi.fn(),
};

const encryption = {
  encrypt: vi.fn((value: string) => `encrypted:${value}`),
  decrypt: vi.fn((value: string) => value.replace('encrypted:', '')),
};

const config = {
  get: vi.fn((key: string): string | undefined => {
    if (key === 'FASTDEPIX_NOTIFICATION_URL') {
      return 'https://crm.example.test/payment-webhooks/fastflow';
    }
    if (key === 'MERCADO_PAGO_ENABLED') return 'true';
    if (key === 'MERCADO_PAGO_ENVIRONMENT') return 'TEST';
    return undefined;
  }),
};

type TransactionCallback = (tx: typeof prisma) => Promise<unknown>;

const prisma = {
  $transaction: vi.fn(async (operation: unknown) => {
    if (typeof operation === 'function') {
      return (operation as TransactionCallback)(prisma);
    }

    return Promise.all(operation as Array<Promise<unknown>>);
  }),
  $executeRawUnsafe: vi.fn(),
  paymentProviderCredential: {
    findFirst: vi.fn(),
  },
  receivable: {
    findUnique: vi.fn(),
  },
  paymentIntent: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  paymentIntentRemoteEvent: {
    create: vi.fn(),
  },
  clientEvent: {
    create: vi.fn(),
  },
  receivableAuditEvent: {
    create: vi.fn(),
    findFirst: vi.fn(),
  },
};

@Module({
  providers: [
    FinanceService,
    FastFlowPaymentProvider,
    FastPixPaymentProvider,
    FastPayPaymentProvider,
    MockPaymentProvider,
    MercadoPagoPaymentProvider,
    PaymentProviderCredentialsService,
    PaymentProviderRegistryService,
    { provide: PAYMENT_PROVIDER, useExisting: PaymentProviderRegistryService },
    { provide: FastDepixApiClient, useValue: apiClient },
    { provide: MercadoPagoApiClient, useValue: mercadoPagoApiClient },
    { provide: PrismaService, useValue: prisma },
    { provide: TokenEncryptionService, useValue: encryption },
    { provide: ConfigService, useValue: config },
  ],
})
class PaymentProviderDiTestModule {}

function activeCredential() {
  const token = `${configuredProvider.toLowerCase()}-active-token`;
  return {
    id: `credential-${configuredProvider.toLowerCase()}`,
    provider: configuredProvider,
    environment: configuredProvider === 'MERCADO_PAGO' ? 'TEST' : 'PRODUCTION',
    active: credentialActive,
    defaultForPix: true,
    companyId: null,
    tokenEncrypted: `encrypted:${token}`,
    environmentProofStatus: configuredProvider === 'MERCADO_PAGO' ? 'VERIFIED_TEST' : null,
    environmentProofEnvironment: configuredProvider === 'MERCADO_PAGO' ? 'TEST' : null,
    environmentProofAccountIdHash: configuredProvider === 'MERCADO_PAGO' ? 'sha256:account' : null,
    environmentProofCredentialFingerprint:
      configuredProvider === 'MERCADO_PAGO'
        ? `sha256:${createHash('sha256').update(`credential:${token}`).digest('hex')}`
        : null,
    environmentProofVerifiedAt: configuredProvider === 'MERCADO_PAGO' ? fixedNow : null,
    environmentProofExpiresAt:
      configuredProvider === 'MERCADO_PAGO'
        ? new Date(fixedNow.getTime() + 24 * 60 * 60 * 1000)
        : null,
    createdAt: fixedNow,
    updatedAt: fixedNow,
  };
}

function findCredential({ where }: { where: Record<string, unknown> }) {
  if (!credentialActive) {
    return Promise.resolve(null);
  }

  if (where.defaultForPix === true) {
    return Promise.resolve(activeCredential());
  }

  if (where.provider === configuredProvider && where.active === true) {
    return Promise.resolve(activeCredential());
  }

  return Promise.resolve(null);
}

function pixInput(provider: PaymentProviderCode = 'FASTFLOW') {
  return {
    receivableId: 'receivable-1',
    amount: new Prisma.Decimal('123.45'),
    description: 'Mensalidade setembro',
    expiresAt: new Date('2026-09-24T00:30:00.000Z'),
    clientName: 'Cliente Teste',
    payerEmail: 'cliente@example.com',
    idempotencyKey: 'intent-1',
    externalReference: 'intent-1',
    payerPhone: '5544999999999',
    notificationUrl:
      provider === 'FASTPAY'
        ? 'https://crm.example.test/payment-webhooks/fastpay'
        : provider === 'FASTPIX'
          ? 'https://crm.example.test/payment-webhooks/fastpix'
          : 'https://crm.example.test/payment-webhooks/fastflow',
  };
}

function mockProviderPixResponse() {
  apiClient.createTransaction.mockResolvedValue({
    id: 'fastdepix-transaction-1',
    status: 'pending',
    amount: '123.45',
    depix_transaction_id: 'depix-1',
    blockchain_tx_id: null,
    qr_code: 'qr-code-data',
    qr_code_text: 'pix-copy-paste',
    qr_code_expires_at: '2026-09-24T00:30:00.000Z',
  });
}

function mockReceivable() {
  prisma.receivable.findUnique.mockResolvedValue({
    id: 'receivable-1',
    clientId: 'client-1',
    clientReferenceId: 'reference-1',
    renewalId: null,
    purpose: 'RENEWAL',
    description: 'Mensalidade setembro',
    amount: new Prisma.Decimal('123.45'),
    dueDate: new Date('2026-09-24T00:00:00.000Z'),
    status: 'PENDENTE',
    paidAt: null,
    canceledAt: null,
    cancelReason: null,
    payerName: null,
    payerPhone: null,
    payerPhoneNormalized: null,
    financialCategoryId: null,
    manualChargeIdempotencyKey: null,
    createdAt: fixedNow,
    updatedAt: fixedNow,
    client: {
      id: 'client-1',
      name: 'Cliente Teste',
      reference: 'CLI-1',
      phoneNormalized: '5544999999999',
    },
    clientReference: {
      id: 'reference-1',
      reference: 'REF-1',
      status: 'ATIVO',
      plan: { name: 'Plano Base' },
    },
    renewal: null,
    paymentTransaction: null,
    paymentIntents: [],
  });
}

function mockCreatedIntent() {
  let currentIntent: Record<string, unknown> | null = null;
  prisma.paymentIntent.create.mockImplementation(({ data }) => {
    currentIntent = {
      id: 'payment-intent-1',
      receivableId: data.receivableId,
      paymentGroupId: null,
      provider: data.provider,
      providerTransactionId: data.providerTransactionId,
      externalStatus: data.externalStatus,
      externalDepixId: data.externalDepixId,
      blockchainTxId: data.blockchainTxId,
      status: data.status,
      amount: data.amount,
      pixCopyPaste: data.pixCopyPaste,
      qrCodeData: data.qrCodeData,
      expiresAt: data.expiresAt,
      paidAt: null,
      lastSyncAt: data.lastSyncAt,
      failureCode: null,
      failureMessage: null,
      createdAt: fixedNow,
      updatedAt: fixedNow,
    };
    return Promise.resolve(currentIntent);
  });
  prisma.paymentIntent.update.mockImplementation(({ data }) => {
    currentIntent = { ...currentIntent, ...data, updatedAt: fixedNow };
    return Promise.resolve(currentIntent);
  });
  prisma.paymentIntent.updateMany.mockImplementation(({ data }) => {
    currentIntent = { ...currentIntent, ...data, updatedAt: fixedNow };
    return Promise.resolve({ count: 1 });
  });
  prisma.paymentIntent.findUniqueOrThrow.mockImplementation(() => Promise.resolve(currentIntent));
}

describe('Payment provider DI pipeline', () => {
  let app: Awaited<ReturnType<typeof NestFactory.createApplicationContext>> | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);
    vi.clearAllMocks();
    configuredProvider = 'FASTFLOW';
    credentialActive = true;
    prisma.paymentProviderCredential.findFirst.mockImplementation(findCredential);
    prisma.paymentIntent.findFirst.mockResolvedValue(null);
    prisma.clientEvent.create.mockResolvedValue({ id: 'event-1' });
    prisma.receivableAuditEvent.create.mockResolvedValue({ id: 'audit-event-1' });
    prisma.receivableAuditEvent.findFirst.mockResolvedValue(null);
    mockProviderPixResponse();
    mercadoPagoApiClient.createOrder.mockResolvedValue({
      id: 'ORD-1',
      integration_data: { application_id: 'sandbox-application-1' },
      total_amount: '123.45',
      external_reference: 'intent-1',
      status: 'action_required',
      status_detail: 'waiting_transfer',
      transactions: {
        payments: [
          {
            id: 'PAY-1',
            amount: '123.45',
            status: 'action_required',
            status_detail: 'waiting_transfer',
            payment_method: {
              id: 'pix',
              type: 'bank_transfer',
              qr_code: 'mp-pix-copy-paste',
              qr_code_base64:
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            },
          },
        ],
      },
    });
    mockReceivable();
    mockCreatedIntent();
  });

  afterEach(async () => {
    await app?.close();
    app = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('declares explicit FastDepix dependencies for FastFlow, FastPIX and FastPay runtime DI', () => {
    const fastFlowDeps = Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      FastFlowPaymentProvider,
    ) as Array<{ index: number; param: unknown }> | undefined;
    const fastPayDeps = Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, FastPayPaymentProvider) as
      Array<{ index: number; param: unknown }> | undefined;
    const fastPixDeps = Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, FastPixPaymentProvider) as
      Array<{ index: number; param: unknown }> | undefined;

    expect(fastFlowDeps).toEqual(
      expect.arrayContaining([
        { index: 0, param: FastDepixApiClient },
        { index: 1, param: PaymentProviderCredentialsService },
      ]),
    );
    expect(fastPayDeps).toEqual(
      expect.arrayContaining([
        { index: 0, param: FastDepixApiClient },
        { index: 1, param: PaymentProviderCredentialsService },
      ]),
    );
    expect(fastPixDeps).toEqual(
      expect.arrayContaining([
        { index: 0, param: FastDepixApiClient },
        { index: 1, param: PaymentProviderCredentialsService },
      ]),
    );
  });

  it('resolves FastFlowPaymentProvider via Nest and creates PIX with one active token lookup', async () => {
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastFlowPaymentProvider);

    expect(provider).toMatchObject({
      apiClient,
      credentials: expect.any(PaymentProviderCredentialsService),
    });

    const result = await provider.createPix(pixInput());

    expect(result).toMatchObject({
      provider: 'FASTFLOW',
      providerTransactionId: 'fastdepix-transaction-1',
      externalStatus: 'pending',
      amount: new Prisma.Decimal('123.45'),
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: 'qr-code-data',
      expiresAt: new Date('2026-09-24T00:30:00.000Z'),
    });
    expect(JSON.stringify(result)).not.toContain('fastflow-active-token');

    expect(prisma.paymentProviderCredential.findFirst).toHaveBeenCalledTimes(1);
    expect(apiClient.createTransaction).toHaveBeenCalledTimes(1);
    expect(apiClient.createTransaction).toHaveBeenCalledWith('fastflow-active-token', {
      amount: 123.45,
      user: { name: 'Cliente Teste' },
      payer_phone: '5544999999999',
      notification_url: 'https://crm.example.test/payment-webhooks/fastflow',
    });
  });

  it('uses the credential identity reserved before a concurrent provider configuration change', async () => {
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastFlowPaymentProvider);

    await provider.createPix({
      ...pixInput(),
      credentialAccess: {
        provider: 'FASTFLOW',
        token: 'reserved-fastflow-token',
        credentialId: '11111111-1111-4111-8111-111111111111',
        environment: 'PRODUCTION',
        credentialFingerprint: 'sha256:reserved-fastflow-token',
        accountIdHash: null,
        proofExpiresAt: null,
      },
    });

    expect(apiClient.createTransaction).toHaveBeenCalledWith(
      'reserved-fastflow-token',
      expect.any(Object),
    );
    expect(prisma.paymentProviderCredential.findFirst).not.toHaveBeenCalled();
  });

  it('normalizes numeric FastFlow transaction IDs to the internal string contract', async () => {
    apiClient.createTransaction.mockResolvedValueOnce({
      id: 75148,
      status: 'pending',
      amount: '30.00',
      depix_transaction_id: 'depix-1',
      blockchain_tx_id: null,
      qr_code: 'qr-code-data',
      qr_code_text: 'pix-copy-paste',
      qr_code_expires_at: '2026-09-24T00:30:00.000Z',
    });
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastFlowPaymentProvider);

    const result = await provider.createPix({
      ...pixInput(),
      amount: new Prisma.Decimal('30.00'),
    });

    expect(result.providerTransactionId).toBe('75148');
    expect(typeof result.providerTransactionId).toBe('string');
  });

  it('keeps string FastFlow transaction IDs unchanged', async () => {
    apiClient.createTransaction.mockResolvedValueOnce({
      id: '75148',
      status: 'pending',
      amount: '30.00',
      depix_transaction_id: 'depix-1',
      blockchain_tx_id: null,
      qr_code: 'qr-code-data',
      qr_code_text: 'pix-copy-paste',
      qr_code_expires_at: '2026-09-24T00:30:00.000Z',
    });
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastFlowPaymentProvider);

    await expect(provider.createPix(pixInput())).resolves.toMatchObject({
      providerTransactionId: '75148',
    });
  });

  it('keeps alphanumeric FastFlow transaction IDs as opaque strings', async () => {
    apiClient.createTransaction.mockResolvedValueOnce({
      id: 'abc-123',
      status: 'pending',
      amount: '30.00',
      depix_transaction_id: 'depix-1',
      blockchain_tx_id: null,
      qr_code: 'qr-code-data',
      qr_code_text: 'pix-copy-paste',
      qr_code_expires_at: '2026-09-24T00:30:00.000Z',
    });
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastFlowPaymentProvider);

    await expect(provider.createPix(pixInput())).resolves.toMatchObject({
      providerTransactionId: 'abc-123',
    });
  });

  it('omits payer_phone from the FastDepix payload when the payer phone is absent', async () => {
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastFlowPaymentProvider);
    const input = pixInput();
    Reflect.deleteProperty(input, 'payerPhone');

    await provider.createPix(input);

    const [, payload] = apiClient.createTransaction.mock.calls[0]!;
    expect(payload.user).toEqual({ name: 'Cliente Teste' });
    expect(payload).not.toHaveProperty('payer_phone');
  });

  it('rejects an explicit provider that is not configured for PIX creation', async () => {
    credentialActive = false;
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(PaymentProviderRegistryService);

    await expect(
      provider.createPix({ ...pixInput('FASTPAY'), provider: 'FASTPAY' }),
    ).rejects.toThrow(NotFoundException);
    expect(apiClient.createTransaction).not.toHaveBeenCalled();
  });

  it('rejects unsupported explicit PIX providers without falling back to mock', async () => {
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(PaymentProviderRegistryService);

    await expect(provider.createPix({ ...pixInput(), provider: 'DEPIX' })).rejects.toThrow(
      BadRequestException,
    );
    expect(apiClient.createTransaction).not.toHaveBeenCalled();
  });

  it.each([undefined, null, '', ' '])(
    'keeps the durable reservation when FastFlow omits transaction ID %s',
    async (id) => {
      apiClient.createTransaction.mockResolvedValueOnce({
        id,
        status: 'pending',
        amount: '30.00',
        depix_transaction_id: 'depix-1',
        blockchain_tx_id: null,
        qr_code: 'qr-code-data',
        qr_code_text: 'pix-copy-paste',
        qr_code_expires_at: '2026-09-24T00:30:00.000Z',
      });
      app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
        logger: false,
      });
      const service = app.get(FinanceService);

      await expect(service.createReceivablePix('receivable-1', 'user-1')).rejects.toThrow(
        'Resposta da API de pagamentos sem transacao obrigatoria.',
      );
      expect(prisma.paymentIntent.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'CREATED' }) }),
      );
    },
  );

  it('resolves FastPayPaymentProvider via Nest and creates PIX without undefined deps', async () => {
    configuredProvider = 'FASTPAY';
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastPayPaymentProvider);

    expect(provider).toMatchObject({
      apiClient,
      credentials: expect.any(PaymentProviderCredentialsService),
    });

    const result = await provider.createPix(pixInput('FASTPAY'));

    expect(result).toMatchObject({
      provider: 'FASTPAY',
      providerTransactionId: 'fastdepix-transaction-1',
      pixCopyPaste: 'pix-copy-paste',
    });
    expect(JSON.stringify(result)).not.toContain('fastpay-active-token');
    expect(prisma.paymentProviderCredential.findFirst).toHaveBeenCalledTimes(1);
    expect(apiClient.createTransaction).toHaveBeenCalledWith('fastpay-active-token', {
      amount: 123.45,
      user: { name: 'Cliente Teste' },
      payer_phone: '5544999999999',
      notification_url: 'https://crm.example.test/payment-webhooks/fastpay',
    });
  });

  it('resolves FastPixPaymentProvider via Nest and uses only the FastPIX token', async () => {
    configuredProvider = 'FASTPIX';
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastPixPaymentProvider);

    expect(provider).toMatchObject({
      apiClient,
      credentials: expect.any(PaymentProviderCredentialsService),
    });

    const result = await provider.createPix(pixInput('FASTPIX'));

    expect(result).toMatchObject({
      provider: 'FASTPIX',
      providerTransactionId: 'fastdepix-transaction-1',
      pixCopyPaste: 'pix-copy-paste',
    });
    expect(JSON.stringify(result)).not.toContain('fastpix-active-token');
    expect(apiClient.createTransaction).toHaveBeenCalledWith('fastpix-active-token', {
      amount: 123.45,
      user: { name: 'Cliente Teste' },
      payer_phone: '5544999999999',
      notification_url: 'https://crm.example.test/payment-webhooks/fastpix',
    });
    expect(apiClient.createTransaction).not.toHaveBeenCalledWith(
      'fastflow-active-token',
      expect.anything(),
    );
  });

  it('resolves PaymentProviderRegistryService via Nest and selects FastFlow without undefined deps', async () => {
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const registry = app.get(PaymentProviderRegistryService);
    expect(app.get(MockPaymentProvider)).toBeDefined();
    expect(app.get(FastFlowPaymentProvider)).toBeDefined();
    expect(app.get(FastPixPaymentProvider)).toBeDefined();
    expect(app.get(FastPayPaymentProvider)).toBeDefined();

    await expect(registry.createPix(pixInput())).resolves.toMatchObject({
      provider: 'FASTFLOW',
      providerTransactionId: 'fastdepix-transaction-1',
    });

    expect(apiClient.createTransaction).toHaveBeenCalledTimes(1);
  });

  it('resolves PaymentProviderRegistryService via Nest and selects FastPay without undefined deps', async () => {
    configuredProvider = 'FASTPAY';
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const registry = app.get(PaymentProviderRegistryService);

    await expect(registry.createPix(pixInput('FASTPAY'))).resolves.toMatchObject({
      provider: 'FASTPAY',
      providerTransactionId: 'fastdepix-transaction-1',
    });

    expect(apiClient.createTransaction).toHaveBeenCalledTimes(1);
    expect(apiClient.createTransaction).toHaveBeenCalledWith(
      'fastpay-active-token',
      expect.objectContaining({
        notification_url: 'https://crm.example.test/payment-webhooks/fastpay',
      }),
    );
  });

  it('resolves Mercado Pago explicitly without changing the default provider path', async () => {
    configuredProvider = 'MERCADO_PAGO';
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const registry = app.get(PaymentProviderRegistryService);

    await expect(
      registry.createPix({ ...pixInput('MERCADO_PAGO'), provider: 'MERCADO_PAGO' }),
    ).resolves.toMatchObject({
      provider: 'MERCADO_PAGO',
      providerTransactionId: 'ORD-1',
      externalDepixId: 'PAY-1',
      pixCopyPaste: 'mp-pix-copy-paste',
      qrCodeData:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    });

    expect(mercadoPagoApiClient.createOrder).toHaveBeenCalledWith(
      'mercado_pago-active-token',
      'intent-1',
      expect.objectContaining({
        external_reference: 'intent-1',
        payer: { email: 'cliente@example.com' },
      }),
    );
    expect(apiClient.createTransaction).not.toHaveBeenCalled();
  });

  it('runs FinanceService.createReceivablePix through registry, credentials and mocked provider client', async () => {
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const service = app.get(FinanceService);

    await expect(service.createReceivablePix('receivable-1', 'user-1')).resolves.toMatchObject({
      id: 'payment-intent-1',
      provider: 'FASTFLOW',
      providerTransactionId: 'fastdepix-transaction-1',
      pixCopyPaste: 'pix-copy-paste',
    });

    expect(apiClient.createTransaction).toHaveBeenCalledTimes(1);
    expect(prisma.paymentIntent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          provider: 'FASTFLOW',
          providerTransactionId: 'fastdepix-transaction-1',
          pixCopyPaste: 'pix-copy-paste',
        }),
      }),
    );
    expect(apiClient.createTransaction).toHaveBeenCalledTimes(1);
  });

  it('runs FinanceService.createReceivablePix through FastFlow with a numeric provider transaction ID', async () => {
    apiClient.createTransaction.mockResolvedValueOnce({
      id: 75148,
      status: 'pending',
      amount: '30.00',
      depix_transaction_id: 'depix-1',
      blockchain_tx_id: null,
      qr_code: 'qr-code-data',
      qr_code_text: 'pix-copy-paste',
      qr_code_expires_at: '2026-09-24T00:30:00.000Z',
    });
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const service = app.get(FinanceService);

    await expect(service.createReceivablePix('receivable-1', 'user-1')).resolves.toMatchObject({
      id: 'payment-intent-1',
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      status: 'WAITING_PAYMENT',
      amount: '30.00',
    });
    expect(prisma.paymentIntent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          providerTransactionId: '75148',
          amount: new Prisma.Decimal('30.00'),
          status: 'WAITING_PAYMENT',
        }),
      }),
    );
  });

  it('runs FinanceService.createReceivablePix through the FastPay pipeline with mocked HTTP', async () => {
    configuredProvider = 'FASTPAY';
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const service = app.get(FinanceService);

    await expect(service.createReceivablePix('receivable-1', 'user-1')).resolves.toMatchObject({
      id: 'payment-intent-1',
      provider: 'FASTPAY',
      providerTransactionId: 'fastdepix-transaction-1',
      pixCopyPaste: 'pix-copy-paste',
    });

    expect(apiClient.createTransaction).toHaveBeenCalledTimes(1);
    expect(prisma.paymentIntent.create).toHaveBeenCalledTimes(1);
  });

  it('returns a controlled error when FastFlow has no active credential', async () => {
    prisma.paymentProviderCredential.findFirst.mockResolvedValue(null);
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastFlowPaymentProvider);

    await expect(provider.createPix({ ...pixInput(), notificationUrl: null })).rejects.toThrow(
      NotFoundException,
    );

    expect(apiClient.createTransaction).not.toHaveBeenCalled();
    expect(prisma.paymentIntent.create).not.toHaveBeenCalled();
  });

  it('returns a controlled error when FastPay has no active credential', async () => {
    configuredProvider = 'FASTPAY';
    prisma.paymentProviderCredential.findFirst.mockResolvedValue(null);
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastPayPaymentProvider);

    await expect(
      provider.createPix({ ...pixInput('FASTPAY'), notificationUrl: null }),
    ).rejects.toThrow(NotFoundException);

    expect(apiClient.createTransaction).not.toHaveBeenCalled();
    expect(prisma.paymentIntent.create).not.toHaveBeenCalled();
  });

  it('returns a controlled error when FastPIX has no active credential', async () => {
    configuredProvider = 'FASTPIX';
    prisma.paymentProviderCredential.findFirst.mockResolvedValue(null);
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastPixPaymentProvider);

    await expect(
      provider.createPix({ ...pixInput('FASTPIX'), notificationUrl: null }),
    ).rejects.toThrow(NotFoundException);

    expect(apiClient.createTransaction).not.toHaveBeenCalled();
    expect(prisma.paymentIntent.create).not.toHaveBeenCalled();
  });

  it('does not use an inactive credential for provider createPix', async () => {
    credentialActive = false;
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const provider = app.get(FastFlowPaymentProvider);

    await expect(provider.createPix(pixInput())).rejects.toThrow(NotFoundException);

    expect(apiClient.createTransaction).not.toHaveBeenCalled();
  });

  it('keeps provider errors from creating a local payment intent', async () => {
    apiClient.createTransaction.mockRejectedValueOnce(
      new NotFoundException('Transacao de pagamento nao encontrada no provider.'),
    );
    app = await NestFactory.createApplicationContext(PaymentProviderDiTestModule, {
      logger: false,
    });
    const service = app.get(FinanceService);

    await expect(service.createReceivablePix('receivable-1', 'user-1')).rejects.toThrow(
      NotFoundException,
    );

    expect(apiClient.createTransaction).toHaveBeenCalledTimes(1);
    expect(prisma.paymentIntent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'CREATED' }) }),
    );
    expect(prisma.clientEvent.create).not.toHaveBeenCalled();
  });
});
