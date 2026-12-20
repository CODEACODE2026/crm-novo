import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PaymentProviderCode, Prisma } from '@prisma/client';
import { createHmac } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseBusinessDate } from '../clients/utils/business-date';
import { CreateFinancialCategoryDto } from './dto/create-financial-category.dto';
import { ManualChargePayerType } from './dto/create-manual-charge.dto';
import { FinanceService } from './finance.service';
import type { PaymentProviderPix, PaymentProviderTransaction } from './payments/payment-provider';

const actorUserId = '22222222-2222-4222-8222-222222222222';

function createAdvisoryLockSimulator() {
  const tails = new Map<string, Promise<void>>();

  return async (key: string, releaseLocks: Array<() => void>) => {
    const previous = tails.get(key) ?? Promise.resolve();
    let releaseCurrent: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });

    tails.set(
      key,
      previous.then(() => current),
    );
    await previous;
    releaseLocks.push(releaseCurrent);
  };
}

type TestCategory = {
  active: boolean;
  id: string;
  name: string;
  type: 'ENTRADA' | 'SAIDA';
};

function categoryMatchesWhere(
  category: TestCategory,
  where: {
    active?: boolean;
    id?: string;
    name?: string | { equals: string; mode?: 'insensitive' };
    NOT?: { id?: string };
    type?: string;
  },
) {
  const nameMatches =
    where.name === undefined
      ? true
      : typeof where.name === 'string'
        ? category.name === where.name
        : where.name.mode === 'insensitive'
          ? category.name.toLocaleLowerCase('pt-BR') ===
            where.name.equals.toLocaleLowerCase('pt-BR')
          : category.name === where.name.equals;

  return (
    (where.id === undefined || category.id === where.id) &&
    nameMatches &&
    (where.type === undefined || category.type === where.type) &&
    (where.active === undefined || category.active === where.active) &&
    (where.NOT?.id === undefined || category.id !== where.NOT.id)
  );
}

function createFinancePrisma() {
  const entryCategory = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Renovação',
    type: 'ENTRADA' as const,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const activationCategory = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Ativação',
    type: 'ENTRADA' as const,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const expenseCategory = {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Servidor',
    type: 'SAIDA' as const,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const client = {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Cliente Financeiro',
    phone: '(44) 99999-9999',
    phoneNormalized: '5544999999999',
    email: null,
    reference: 'FIN-001',
    planId: '55555555-5555-4555-8555-555555555555',
    recurringValue: new Prisma.Decimal('50.00'),
    dueDate: parseBusinessDate('2026-10-10'),
    billingAnchorDay: 10,
    billingNoticeDays: 5,
    preferredPixProvider: null as PaymentProviderCode | null,
    notes: null,
    status: 'ATIVO' as 'PENDENTE_PAGAMENTO' | 'ATIVO' | 'INATIVO' | 'CANCELADO',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const plan = {
    id: client.planId,
    name: 'Mensal',
    durationMonths: 1,
    defaultValue: new Prisma.Decimal('50.00'),
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const clientReference = {
    id: '99999999-9999-4999-8999-999999999999',
    clientId: client.id,
    reference: client.reference,
    planId: client.planId,
    recurringValue: client.recurringValue,
    dueDate: client.dueDate,
    billingAnchorDay: client.billingAnchorDay,
    billingNoticeDays: client.billingNoticeDays,
    notes: client.notes,
    status: client.status,
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
    plan,
  };
  const siblingReference = {
    ...clientReference,
    id: '88888888-8888-4888-8888-888888888888',
    reference: 'IRMÃ-001',
    status: 'ATIVO',
    dueDate: parseBusinessDate('2026-12-15'),
    billingAnchorDay: 15,
    updatedAt: new Date(clientReference.updatedAt),
  };
  const renewal = {
    id: '66666666-6666-4666-8666-666666666666',
    clientId: client.id,
    planId: client.planId,
    planName: 'Mensal',
    previousDueDate: parseBusinessDate('2026-09-10'),
    newDueDate: parseBusinessDate('2026-10-10'),
    amount: new Prisma.Decimal('50.00'),
    idempotencyKey: 'renewal-key',
    createdByUserId: actorUserId,
    createdAt: new Date(),
  };
  const receivable = {
    id: '77777777-7777-4777-8777-777777777777',
    clientId: client.id,
    clientReferenceId: clientReference.id,
    renewalId: renewal.id as string | null,
    purpose: 'RENEWAL' as 'RENEWAL' | 'INITIAL_ACTIVATION' | 'REACTIVATION' | 'MANUAL_CHARGE',
    description: 'Renovacao - Plano Mensal',
    amount: new Prisma.Decimal('50.00'),
    dueDate: parseBusinessDate('2026-10-10'),
    status: 'PENDENTE',
    paidAt: null as Date | null,
    canceledAt: null as Date | null,
    cancelReason: null as string | null,
    payerName: null as string | null,
    payerPhone: null as string | null,
    payerPhoneNormalized: null as string | null,
    financialCategoryId: null as string | null,
    manualChargeIdempotencyKey: null as string | null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const categories = [entryCategory, activationCategory, expenseCategory];
  const transactions: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];
  const paymentIntents: Array<Record<string, unknown>> = [];
  const paymentIntentRecoveryReviews: Array<Record<string, unknown>> = [];
  const paymentIntentRemoteEvents: Array<Record<string, unknown>> = [];
  const webhookEvents: Array<Record<string, unknown>> = [];
  const webhookDeliveries: Array<Record<string, unknown>> = [];
  const reactivation = {
    id: 'abababab-abab-4bab-8bab-abababababab',
    clientId: client.id,
    clientReferenceId: clientReference.id,
    receivableId: receivable.id,
    planId: plan.id,
    previousPlanId: clientReference.planId,
    previousPlanName: 'Anual',
    previousAmount: new Prisma.Decimal('0.00'),
    previousDueDate: parseBusinessDate('2027-09-28'),
    previousBillingAnchorDay: 28,
    previousStatus: 'CANCELADO' as const,
    activationDate: parseBusinessDate('2026-09-30'),
    billingAnchorDay: 30,
    recurringValue: new Prisma.Decimal('30.00'),
    status: 'PENDING' as const,
    idempotencyKey: 'reactivation-key',
    createdByUserId: actorUserId,
    paidAt: null as Date | null,
    canceledAt: null as Date | null,
    cancelReason: null as string | null,
    createdAt: new Date(),
    updatedAt: new Date(),
    plan,
  };
  const acquireAdvisoryLock = createAdvisoryLockSimulator();
  const lockContext = new AsyncLocalStorage<Array<() => void>>();
  const executeRawUnsafe = vi.fn(async (_query: string, ...values: unknown[]) => {
    await acquireAdvisoryLock(String(values[0]), lockContext.getStore() ?? []);
    return 0;
  });
  const provider = {
    createPix: vi.fn((input?: { provider?: PaymentProviderCode }): Promise<PaymentProviderPix> => {
      const providerTransactionId = `mock-provider-${paymentIntents.length + 1}`;

      return Promise.resolve({
        provider: input?.provider ?? 'MOCK',
        providerTransactionId,
        externalStatus: 'pending',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'WAITING_PAYMENT' as const,
        amount: receivable.amount,
        pixCopyPaste: `MOCK-PIX|${providerTransactionId}|50.00`,
        qrCodeData: `mock://pix/${providerTransactionId}`,
        expiresAt: new Date('2026-10-10T00:30:00.000Z'),
      });
    }),
    getPixStatus: vi.fn(),
    getPixTransaction: vi.fn(),
    getPixTransactionWithAccess: vi.fn(),
    cancelPix: vi.fn(),
    markPixPaid: vi.fn(),
  };

  const activeProviderCredential = (providerCode: PaymentProviderCode) => ({
    id: `credential-${providerCode.toLowerCase()}`,
    provider: providerCode,
    environment: providerCode === 'MERCADO_PAGO' ? ('TEST' as const) : ('PRODUCTION' as const),
    active: true,
    companyId: null,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
  });

  const tx = {
    $executeRawUnsafe: executeRawUnsafe,
    financialCategory: {
      findFirst: ({
        where,
      }: {
        where: {
          id?: string;
          name?: string | { equals: string; mode?: 'insensitive' };
          type?: string;
          active?: boolean;
          NOT?: { id?: string };
        };
      }) =>
        Promise.resolve(
          categories.find((category) => categoryMatchesWhere(category, where)) ?? null,
        ),
      findMany: () =>
        Promise.resolve(
          [...categories].sort((left, right) => {
            if (left.type !== right.type) return left.type.localeCompare(right.type);
            if (left.active !== right.active) return left.active ? -1 : 1;
            return left.name.localeCompare(right.name);
          }),
        ),
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(categories.find((category) => category.id === where.id) ?? null),
      create: ({
        data,
      }: {
        data: { active: boolean; name: string; type: 'ENTRADA' | 'SAIDA' };
      }) => {
        const duplicate = categories.some(
          (category) => category.name === data.name && category.type === data.type,
        );

        if (duplicate) {
          throw new Prisma.PrismaClientKnownRequestError('Duplicate category', {
            clientVersion: 'test',
            code: 'P2002',
          });
        }

        const category = {
          id: `category-${categories.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        categories.push(category);
        return Promise.resolve(category);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<{ active: boolean; name: string; type: 'ENTRADA' | 'SAIDA' }>;
      }) => {
        const category = categories.find((item) => item.id === where.id);
        if (!category) throw new Error('Category not found');

        const nextName = data.name ?? category.name;
        const nextType = data.type ?? category.type;
        const duplicate = categories.some(
          (item) => item.id !== category.id && item.name === nextName && item.type === nextType,
        );

        if (duplicate) {
          throw new Prisma.PrismaClientKnownRequestError('Duplicate category', {
            clientVersion: 'test',
            code: 'P2002',
          });
        }

        Object.assign(category, data, { updatedAt: new Date() });
        return Promise.resolve(category);
      },
      delete: ({ where }: { where: { id: string } }) => {
        const index = categories.findIndex((category) => category.id === where.id);
        if (index === -1) throw new Error('Category not found');
        const [category] = categories.splice(index, 1);
        return Promise.resolve(category);
      },
    },
    financialTransaction: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        if (
          data.receivableId &&
          transactions.some((transaction) => transaction.receivableId === data.receivableId)
        ) {
          throw new ConflictException('duplicate receivable transaction');
        }

        const transaction = {
          id: `transaction-${transactions.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        transactions.push(transaction);
        return Promise.resolve(transaction);
      },
      findUniqueOrThrow: ({ where }: { where: { id: string } }) => {
        const transaction = transactions.find((item) => item.id === where.id);

        if (!transaction) {
          throw new Error('Transaction not found');
        }

        return Promise.resolve({
          ...transaction,
          category: categories.find((category) => category.id === transaction.categoryId),
          client,
          clientReference,
          receivable: { ...receivable, clientReference },
        });
      },
    },
    clientReference: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(
          [clientReference, siblingReference].find((reference) => reference.id === where.id) ??
            null,
        ),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<typeof clientReference>;
      }) => {
        const reference = [clientReference, siblingReference].find((item) => item.id === where.id);
        if (!reference) throw new Error('Reference not found');
        Object.assign(reference, data);
        if (reference.id === clientReference.id) {
          Object.assign(client, data);
        }
        return Promise.resolve(reference);
      },
    },
    receivable: {
      findFirst: ({ where }: { where: Record<string, unknown> }) => {
        const matchesManualKey =
          where.purpose === 'MANUAL_CHARGE' &&
          receivable.purpose === 'MANUAL_CHARGE' &&
          where.manualChargeIdempotencyKey === receivable.manualChargeIdempotencyKey;

        return Promise.resolve(matchesManualKey ? { ...receivable } : null);
      },
      findUnique: (args?: {
        include?: { paymentIntents?: { where?: { status?: { in: string[] } } } };
      }) => {
        const allowedStatuses = args?.include?.paymentIntents?.where?.status?.in;

        return Promise.resolve({
          ...receivable,
          client: receivable.clientId ? { ...client, plan } : null,
          clientReference: receivable.clientReferenceId ? { ...clientReference, plan } : null,
          financialCategory: receivable.financialCategoryId
            ? (categories.find((category) => category.id === receivable.financialCategoryId) ??
              null)
            : null,
          renewal,
          reactivation: receivable.purpose === 'REACTIVATION' ? reactivation : null,
          paymentTransaction:
            transactions.find((transaction) => transaction.receivableId === receivable.id) ?? null,
          paymentIntents: allowedStatuses
            ? paymentIntents.filter((intent) => allowedStatuses.includes(String(intent.status)))
            : paymentIntents,
        });
      },
      findUniqueOrThrow: ({ where }: { where: { id: string } }) => {
        if (where.id !== receivable.id) {
          throw new Error('Receivable not found');
        }

        return Promise.resolve({
          ...receivable,
          client: receivable.clientId ? { ...client, plan } : null,
          clientReference: receivable.clientReferenceId ? { ...clientReference, plan } : null,
          financialCategory: receivable.financialCategoryId
            ? (categories.find((category) => category.id === receivable.financialCategoryId) ??
              null)
            : null,
          renewal,
          reactivation: receivable.purpose === 'REACTIVATION' ? reactivation : null,
          paymentTransaction:
            transactions.find((transaction) => transaction.receivableId === receivable.id) ?? null,
          paymentIntents,
        });
      },
      create: ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(receivable, {
          id: `manual-receivable-${String(Date.now())}`,
          renewalId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
          amount: new Prisma.Decimal(String(data.amount)),
        });
        return Promise.resolve({ ...receivable });
      },
      update: ({ data }: { data: Partial<typeof receivable> }) => {
        Object.assign(receivable, data);
        return Promise.resolve({
          ...receivable,
          client: receivable.clientId ? { ...client, plan } : null,
          clientReference: receivable.clientReferenceId ? { ...clientReference, plan } : null,
          financialCategory: receivable.financialCategoryId
            ? (categories.find((category) => category.id === receivable.financialCategoryId) ??
              null)
            : null,
          renewal,
          reactivation: receivable.purpose === 'REACTIVATION' ? reactivation : null,
          paymentTransaction: null,
          paymentIntents,
        });
      },
      count: ({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === receivable.id ? 1 : 0),
    },
    paymentIntent: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        const intent = {
          id: `intent-${paymentIntents.length + 1}`,
          createdAt: new Date('2026-10-10T00:00:00.000Z'),
          updatedAt: new Date('2026-10-10T00:00:00.000Z'),
          paidAt: null,
          lastSyncAt: null,
          failureCode: null,
          failureMessage: null,
          providerTransactionId: null,
          providerExternalReference: null,
          providerApplicationId: null,
          externalDepixId: null,
          blockchainTxId: null,
          pixCopyPaste: null,
          qrCodeData: null,
          remoteState: null,
          remoteAttemptedAt: null,
          remoteConfirmedAt: null,
          remoteUncertainAt: null,
          remoteLastErrorCode: null,
          remoteLastErrorMessage: null,
          ...data,
        };
        paymentIntents.push(intent);
        return Promise.resolve(intent);
      },
      findFirst: ({
        where,
      }: {
        where: {
          OR?: Array<{ receivableId?: { in: string[] } }>;
          provider?: string;
          providerTransactionId?: string;
          providerExternalReference?: string;
          receivableId?: string;
          status?: { in: string[] };
        };
      }) =>
        Promise.resolve(
          paymentIntents.find((intent) => {
            const ids = where.OR?.[0]?.receivableId?.in;
            return (
              (ids === undefined || ids.includes(String(intent.receivableId))) &&
              (where.status === undefined || where.status.in.includes(String(intent.status))) &&
              (where.receivableId === undefined || intent.receivableId === where.receivableId) &&
              (where.provider === undefined || intent.provider === where.provider) &&
              (where.providerTransactionId === undefined ||
                intent.providerTransactionId === where.providerTransactionId) &&
              (where.providerExternalReference === undefined ||
                intent.providerExternalReference === where.providerExternalReference)
            );
          }) ?? null,
        ),
      findMany: ({ where }: { where: { receivableId: string } }) =>
        Promise.resolve(
          paymentIntents.filter((intent) => intent.receivableId === where.receivableId),
        ),
      findUnique: ({
        where,
        include,
      }: {
        where: { id: string };
        include?: { receivable?: unknown };
      }) => {
        const intent = paymentIntents.find((item) => item.id === where.id);
        if (!intent) return Promise.resolve(null);
        return Promise.resolve(
          include?.receivable
            ? {
                ...intent,
                receivable: {
                  ...receivable,
                  client: { ...client, plan },
                  paymentTransaction:
                    transactions.find((item) => item.receivableId === receivable.id) ?? null,
                },
              }
            : intent,
        );
      },
      findUniqueOrThrow: ({ where }: { where: { id: string } }) => {
        const intent = paymentIntents.find((item) => item.id === where.id);
        if (!intent) throw new Error('Intent not found');
        return Promise.resolve(intent);
      },
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const intent = paymentIntents.find((item) => item.id === where.id);
        if (!intent) throw new Error('Intent not found');
        Object.assign(intent, data, { updatedAt: new Date('2026-10-10T00:01:00.000Z') });
        return Promise.resolve(intent);
      },
      updateMany: ({
        where,
        data,
      }: {
        where: {
          id?: string | { not: string };
          receivableId?: string;
          status?: { in?: string[]; not?: string };
          updatedAt?: Date;
          providerTransactionId?: string | null;
          provider?: PaymentProviderCode;
          remoteState?: string | { in?: string[] };
        };
        data: Record<string, unknown>;
      }) => {
        const statusWhere = where.status as unknown as
          string | { in?: string[]; not?: string } | undefined;
        const remoteStateWhere = where.remoteState;
        const matches = paymentIntents.filter((intent) => {
          const idMatches =
            where.id === undefined
              ? true
              : typeof where.id === 'string'
                ? intent.id === where.id
                : intent.id !== where.id.not;

          return (
            idMatches &&
            (where.receivableId === undefined || intent.receivableId === where.receivableId) &&
            (where.updatedAt === undefined ||
              (intent.updatedAt as Date).getTime() === where.updatedAt.getTime()) &&
            (where.providerTransactionId === undefined ||
              intent.providerTransactionId === where.providerTransactionId) &&
            (where.provider === undefined || intent.provider === where.provider) &&
            (typeof remoteStateWhere !== 'string' || intent.remoteState === remoteStateWhere) &&
            (typeof remoteStateWhere === 'string' ||
              remoteStateWhere?.in === undefined ||
              remoteStateWhere.in.includes(String(intent.remoteState))) &&
            (typeof statusWhere !== 'string' || intent.status === statusWhere) &&
            (typeof statusWhere === 'string' ||
              statusWhere?.not === undefined ||
              intent.status !== statusWhere.not) &&
            (typeof statusWhere === 'string' ||
              statusWhere?.in === undefined ||
              statusWhere.in.includes(String(intent.status)))
          );
        });

        matches.forEach((intent) => {
          Object.assign(intent, data, { updatedAt: new Date('2026-10-10T00:01:00.000Z') });
        });
        return Promise.resolve({ count: matches.length });
      },
    },
    paymentIntentRecoveryReview: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        const review = {
          id: `recovery-review-${paymentIntentRecoveryReviews.length + 1}`,
          createdAt: new Date(),
          confirmedAt: null,
          confirmedByUserId: null,
          justification: null,
          ...data,
        };
        paymentIntentRecoveryReviews.push(review);
        return Promise.resolve(review);
      },
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(
          paymentIntentRecoveryReviews.find((review) => review.id === where.id) ?? null,
        ),
      findUniqueOrThrow: ({ where }: { where: { id: string } }) => {
        const review = paymentIntentRecoveryReviews.find((item) => item.id === where.id);
        if (!review) throw new Error('Recovery review not found');
        return Promise.resolve(review);
      },
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const review = paymentIntentRecoveryReviews.find((item) => item.id === where.id);
        if (!review) throw new Error('Recovery review not found');
        Object.assign(review, data);
        return Promise.resolve(review);
      },
    },
    paymentIntentRemoteEvent: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        const event = {
          id: `remote-event-${paymentIntentRemoteEvents.length + 1}`,
          createdAt: new Date(),
          ...data,
        };
        paymentIntentRemoteEvents.push(event);
        return Promise.resolve(event);
      },
    },
    paymentProviderCredential: {
      findFirst: ({ where }: { where: { provider: PaymentProviderCode } }) =>
        Promise.resolve(activeProviderCredential(where.provider)),
    },
    client: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === client.id ? { ...client } : null),
      update: ({ data }: { data: Partial<typeof client> }) => {
        Object.assign(client, data);
        return Promise.resolve(client);
      },
    },
    clientReferenceReactivation: {
      update: ({ data }: { data: Partial<typeof reactivation> }) => {
        Object.assign(reactivation, data);
        return Promise.resolve(reactivation);
      },
    },
    clientStatusHistory: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        events.push({ type: 'CLIENT_STATUS_HISTORY', ...data });
        return Promise.resolve(data);
      },
    },
    clientEvent: {
      findFirst: ({
        where,
      }: {
        where: { clientId?: string; type?: string; metadata?: { path: string[]; equals: string } };
      }) =>
        Promise.resolve(
          events.find((event) => {
            const metadataKey = where.metadata?.path[0];

            return (
              (where.clientId === undefined || event.clientId === where.clientId) &&
              (where.type === undefined || event.type === where.type) &&
              typeof event.metadata === 'object' &&
              event.metadata !== null &&
              metadataKey !== undefined &&
              metadataKey in event.metadata &&
              (event.metadata as Record<string, unknown>)[metadataKey] === where.metadata?.equals
            );
          }) ?? null,
        ),
      create: ({ data }: { data: Record<string, unknown> }) => {
        events.push(data);
        return Promise.resolve(data);
      },
    },
    messageDispatch: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    paymentWebhookEvent: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        if (
          webhookEvents.some(
            (event) =>
              event.provider === data.provider &&
              event.providerTransactionId === data.providerTransactionId &&
              event.status === data.status &&
              event.eventKey === data.eventKey,
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError('duplicate webhook', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }

        webhookEvents.push(data);
        return Promise.resolve(data);
      },
    },
    paymentWebhookDelivery: {
      upsert: ({
        where,
        create,
      }: {
        where: {
          provider_environment_accountIdHash_requestId_resourceId: Record<string, unknown>;
        };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const identity = where.provider_environment_accountIdHash_requestId_resourceId;
        const existing = webhookDeliveries.find(
          (delivery) =>
            delivery.provider === identity.provider &&
            delivery.environment === identity.environment &&
            delivery.accountIdHash === identity.accountIdHash &&
            delivery.requestId === identity.requestId &&
            delivery.resourceId === identity.resourceId,
        );

        if (existing) return Promise.resolve(existing);

        const delivery = {
          id: `webhook-delivery-${webhookDeliveries.length + 1}`,
          attemptCount: 0,
          leaseExpiresAt: null,
          lastErrorCode: null,
          lastErrorAt: null,
          completedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        webhookDeliveries.push(delivery);
        return Promise.resolve(delivery);
      },
      updateMany: ({
        where,
        data,
      }: {
        where: Record<string, unknown> & {
          OR?: Array<Record<string, unknown>>;
          status?: string;
        };
        data: Record<string, unknown> & { attemptCount?: { increment: number } };
      }) => {
        const matchesStatus = (
          delivery: Record<string, unknown>,
          condition: Record<string, unknown>,
        ) => {
          if (typeof condition.status === 'string') {
            if (delivery.status !== condition.status) return false;
          } else if (condition.status && typeof condition.status === 'object') {
            const statuses = (condition.status as { in?: string[] }).in;
            if (statuses && !statuses.includes(String(delivery.status))) return false;
          }

          const lease = condition.leaseExpiresAt as { lte?: Date } | undefined;
          if (lease?.lte) {
            if (!(delivery.leaseExpiresAt instanceof Date)) return false;
            if (delivery.leaseExpiresAt > lease.lte) return false;
          }

          return true;
        };
        const matches = webhookDeliveries.filter((delivery) => {
          for (const key of [
            'id',
            'provider',
            'environment',
            'accountIdHash',
            'requestId',
            'resourceId',
            'paymentIntentId',
          ]) {
            if (where[key] !== undefined && delivery[key] !== where[key]) return false;
          }

          if (where.status !== undefined && delivery.status !== where.status) return false;
          if (where.OR && !where.OR.some((condition) => matchesStatus(delivery, condition))) {
            return false;
          }
          return true;
        });

        for (const delivery of matches) {
          const increment = data.attemptCount?.increment;
          Object.assign(delivery, data, {
            ...(increment === undefined
              ? {}
              : { attemptCount: Number(delivery.attemptCount) + increment }),
            updatedAt: new Date(),
          });
        }

        return Promise.resolve({ count: matches.length });
      },
      findFirstOrThrow: ({ where }: { where: Record<string, unknown> }) => {
        const delivery = webhookDeliveries.find((candidate) =>
          Object.entries(where).every(([key, value]) => candidate[key] === value),
        );
        if (!delivery) throw new Error('Webhook delivery not found');
        return Promise.resolve(delivery);
      },
    },
    receivableAuditEvent: {
      findFirst: ({
        where,
      }: {
        where: {
          eventType?: string;
          metadata?: { path: string[]; equals: string };
          receivableId?: string;
        };
      }) =>
        Promise.resolve(
          auditEvents.find((event) => {
            const metadataKey = where.metadata?.path[0];

            return (
              (where.receivableId === undefined || event.receivableId === where.receivableId) &&
              (where.eventType === undefined || event.eventType === where.eventType) &&
              (metadataKey === undefined ||
                (typeof event.metadata === 'object' &&
                  event.metadata !== null &&
                  metadataKey in event.metadata &&
                  (event.metadata as Record<string, unknown>)[metadataKey] ===
                    where.metadata?.equals))
            );
          }) ?? null,
        ),
      create: ({ data }: { data: Record<string, unknown> }) => {
        const event = {
          id: `audit-${auditEvents.length + 1}`,
          createdAt: new Date(),
          ...data,
        };
        auditEvents.push(event);
        return Promise.resolve(event);
      },
    },
  };

  return {
    entryCategory,
    activationCategory,
    expenseCategory,
    client,
    clientReference,
    siblingReference,
    reactivation,
    plan,
    receivable,
    paymentIntents,
    paymentIntentRecoveryReviews,
    transactions,
    events,
    auditEvents,
    prisma: {
      financialCategory: tx.financialCategory,
      financialTransaction: {
        ...tx.financialTransaction,
        findUnique: ({ where }: { where: { id: string } }) =>
          tx.financialTransaction.findUniqueOrThrow({ where }).catch(() => null),
      },
      client: {
        findUnique: tx.client.findUnique,
        update: tx.client.update,
        count: ({ where }: { where: { id: string } }) =>
          Promise.resolve(where.id === client.id ? 1 : 0),
      },
      clientReferenceReactivation: tx.clientReferenceReactivation,
      clientStatusHistory: tx.clientStatusHistory,
      messageDispatch: tx.messageDispatch,
      receivable: tx.receivable,
      paymentIntent: tx.paymentIntent,
      paymentIntentRecoveryReview: tx.paymentIntentRecoveryReview,
      paymentIntentRemoteEvent: tx.paymentIntentRemoteEvent,
      paymentProviderCredential: tx.paymentProviderCredential,
      paymentWebhookEvent: tx.paymentWebhookEvent,
      paymentWebhookDelivery: tx.paymentWebhookDelivery,
      receivableAuditEvent: tx.receivableAuditEvent,
      $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => {
        const releaseLocks: Array<() => void> = [];
        const snapshots = {
          client: { ...client },
          clientReference: { ...clientReference },
          siblingReference: { ...siblingReference },
          receivable: { ...receivable },
          reactivation: { ...reactivation },
          transactions: transactions.map((transaction) => ({ ...transaction })),
          events: events.map((event) => ({ ...event })),
          auditEvents: auditEvents.map((event) => ({ ...event })),
          paymentIntents: paymentIntents.map((intent) => ({ ...intent })),
          paymentIntentRecoveryReviews: paymentIntentRecoveryReviews.map((review) => ({
            ...review,
          })),
          paymentIntentRemoteEvents: paymentIntentRemoteEvents.map((event) => ({ ...event })),
          webhookEvents: webhookEvents.map((event) => ({ ...event })),
          webhookDeliveries: webhookDeliveries.map((delivery) => ({ ...delivery })),
        };
        return lockContext.run(releaseLocks, async () => {
          try {
            return await callback(tx);
          } catch (error) {
            Object.assign(client, snapshots.client);
            Object.assign(clientReference, snapshots.clientReference);
            Object.assign(siblingReference, snapshots.siblingReference);
            Object.assign(receivable, snapshots.receivable);
            Object.assign(reactivation, snapshots.reactivation);
            transactions.splice(0, transactions.length, ...snapshots.transactions);
            events.splice(0, events.length, ...snapshots.events);
            auditEvents.splice(0, auditEvents.length, ...snapshots.auditEvents);
            paymentIntents.splice(0, paymentIntents.length, ...snapshots.paymentIntents);
            paymentIntentRecoveryReviews.splice(
              0,
              paymentIntentRecoveryReviews.length,
              ...snapshots.paymentIntentRecoveryReviews,
            );
            paymentIntentRemoteEvents.splice(
              0,
              paymentIntentRemoteEvents.length,
              ...snapshots.paymentIntentRemoteEvents,
            );
            webhookEvents.splice(0, webhookEvents.length, ...snapshots.webhookEvents);
            webhookDeliveries.splice(0, webhookDeliveries.length, ...snapshots.webhookDeliveries);
            throw error;
          } finally {
            releaseLocks.reverse().forEach((release) => release());
          }
        });
      },
    },
    provider,
    credentials: {
      ensureEligiblePixCreationProvider: vi.fn().mockResolvedValue(undefined),
      getWebhookSecret: vi.fn().mockResolvedValue('webhook-secret'),
      getActiveMercadoPagoAccess: vi.fn().mockResolvedValue({
        token: 'not-a-real-token',
        credentialId: '11111111-1111-4111-8111-111111111111',
        environment: 'TEST',
        credentialFingerprint: 'sha256:credential',
        accountIdHash: 'sha256:account',
        proofExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      }),
      resolveWebhookAccess: vi.fn().mockImplementation((providerCode: PaymentProviderCode) =>
        Promise.resolve({
          secret: 'webhook-secret',
          access: {
            provider: providerCode,
            token: 'not-a-real-token',
            credentialId: '11111111-1111-4111-8111-111111111111',
            environment: providerCode === 'MERCADO_PAGO' ? 'TEST' : 'PRODUCTION',
            credentialFingerprint: 'sha256:credential',
            accountIdHash: 'sha256:account',
            proofExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          },
        }),
      ),
      resolvePixRecoveryAccess: vi
        .fn()
        .mockImplementation((providerCode: PaymentProviderCode, credentialId: string) =>
          Promise.resolve({
            provider: providerCode,
            token: 'not-a-real-token',
            credentialId,
            environment: providerCode === 'MERCADO_PAGO' ? 'TEST' : 'PRODUCTION',
            credentialFingerprint: `sha256:${credentialId}`,
            accountIdHash: `sha256:account:${credentialId}`,
            proofExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          }),
        ),
    },
    config: {
      get: vi.fn((key: string): string | undefined => new Map<string, string>().get(key)),
    },
    webhookEvents,
    webhookDeliveries,
    tx,
  };
}

function createWebhookSignature(payload: string, secret = 'webhook-secret') {
  return `sha256=${createHmac('sha256', secret).update(Buffer.from(payload)).digest('hex')}`;
}

function createMercadoPagoWebhookSignature(
  dataId: string,
  requestId = 'mp-request-1',
  timestamp = String(Date.now()),
  secret = 'webhook-secret',
) {
  const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`;
  return `ts=${timestamp},v1=${createHmac('sha256', secret).update(manifest).digest('hex')}`;
}

function mercadoPagoTransaction(
  overrides: Partial<{
    provider: 'MERCADO_PAGO' | 'FASTFLOW';
    providerTransactionId: string;
    externalReference: string | null;
    externalDepixId: string | null;
    externalStatus: string | null;
    status: 'WAITING_PAYMENT' | 'PAID' | 'EXPIRED' | 'CANCELED' | 'FAILED' | 'REFUNDED';
    amount: Prisma.Decimal;
    currency: string | null;
    environment: 'TEST' | 'PRODUCTION';
    paymentMethodId: string | null;
    paymentMethodType: string | null;
    liveMode: boolean | null;
    paymentCount: number;
    orderTotalAmount: Prisma.Decimal | null;
    orderTotalPaidAmount: Prisma.Decimal | null;
    countryCode: string | null;
    orderStatus: string | null;
    orderStatusDetail: string | null;
    paymentStatus: string | null;
    paymentStatusDetail: string | null;
    providerCredentialId: string | null;
    providerCredentialFingerprint: string | null;
    providerAccountIdHash: string | null;
    providerApplicationId: string | null;
    environmentProofExpiresAt: Date | null;
    paidAt: Date | null;
  }> = {},
) {
  return {
    provider: overrides.provider ?? ('MERCADO_PAGO' as const),
    providerTransactionId: overrides.providerTransactionId ?? 'mp-order-1',
    externalReference: overrides.externalReference ?? 'mp-intent-1',
    externalDepixId: overrides.externalDepixId ?? 'mp-payment-1',
    externalStatus: overrides.externalStatus ?? 'processed/accredited',
    blockchainTxId: null,
    status: overrides.status ?? ('PAID' as const),
    amount: overrides.amount ?? new Prisma.Decimal('50.00'),
    pixCopyPaste: null,
    qrCodeData: null,
    expiresAt: null,
    paidAt: overrides.paidAt ?? new Date('2026-10-10T12:00:00.000Z'),
    failureCode: null,
    failureMessage: null,
    currency: overrides.currency ?? 'BRL',
    environment: overrides.environment ?? ('TEST' as const),
    paymentMethodId: overrides.paymentMethodId ?? 'pix',
    paymentMethodType: overrides.paymentMethodType ?? 'bank_transfer',
    liveMode: overrides.liveMode !== undefined ? overrides.liveMode : false,
    paymentCount: overrides.paymentCount ?? 1,
    orderTotalAmount: overrides.orderTotalAmount ?? new Prisma.Decimal('50.00'),
    orderTotalPaidAmount:
      overrides.orderTotalPaidAmount !== undefined
        ? overrides.orderTotalPaidAmount
        : (overrides.amount ?? new Prisma.Decimal('50.00')),
    countryCode: overrides.countryCode !== undefined ? overrides.countryCode : 'BRA',
    orderStatus: overrides.orderStatus ?? 'processed',
    orderStatusDetail: overrides.orderStatusDetail ?? 'accredited',
    paymentStatus: overrides.paymentStatus ?? 'processed',
    paymentStatusDetail: overrides.paymentStatusDetail ?? 'accredited',
    providerCredentialId:
      overrides.providerCredentialId !== undefined
        ? overrides.providerCredentialId
        : '11111111-1111-4111-8111-111111111111',
    providerCredentialFingerprint:
      overrides.providerCredentialFingerprint !== undefined
        ? overrides.providerCredentialFingerprint
        : 'sha256:credential',
    providerAccountIdHash:
      overrides.providerAccountIdHash !== undefined
        ? overrides.providerAccountIdHash
        : 'sha256:account',
    providerApplicationId:
      overrides.providerApplicationId !== undefined
        ? overrides.providerApplicationId
        : 'sandbox-application-1',
    environmentProofExpiresAt:
      overrides.environmentProofExpiresAt !== undefined
        ? overrides.environmentProofExpiresAt
        : new Date(Date.now() + 60 * 60 * 1000),
  };
}

function seedMercadoPagoIntent(
  fake: ReturnType<typeof createFinancePrisma>,
  overrides: Record<string, unknown> = {},
) {
  const intent = {
    id: 'mp-intent-1',
    receivableId: fake.receivable.id,
    paymentGroupId: null,
    provider: 'MERCADO_PAGO',
    providerEnvironment: 'TEST',
    providerTransactionId: 'mp-order-1',
    providerExternalReference: 'mp-intent-1',
    providerCredentialId: '11111111-1111-4111-8111-111111111111',
    providerCredentialFingerprint: 'sha256:credential',
    providerAccountIdHash: 'sha256:account',
    providerApplicationId: 'sandbox-application-1',
    externalStatus: 'action_required/waiting_transfer',
    externalDepixId: 'mp-payment-1',
    blockchainTxId: null,
    status: 'WAITING_PAYMENT',
    amount: new Prisma.Decimal('50.00'),
    pixCopyPaste: 'pix-copy-paste',
    qrCodeData: null,
    expiresAt: new Date('2026-10-10T13:00:00.000Z'),
    paidAt: null,
    lastSyncAt: null,
    failureCode: null,
    failureMessage: null,
    createdAt: new Date('2026-10-10T11:00:00.000Z'),
    updatedAt: new Date('2026-10-10T11:00:00.000Z'),
    ...overrides,
  };
  fake.paymentIntents.push(intent);
  return intent;
}

function reconciliationTransaction(
  overrides: Partial<{
    provider: PaymentProviderCode;
    providerTransactionId: string;
    externalStatus: string | null;
    status: 'WAITING_PAYMENT' | 'PAID' | 'EXPIRED' | 'CANCELED' | 'FAILED' | 'REFUNDED';
    amount: Prisma.Decimal;
    pixCopyPaste: string | null;
    qrCodeData: string | null;
    expiresAt: Date | null;
    paidAt: Date | null;
  }> = {},
) {
  return {
    provider: overrides.provider ?? ('FASTFLOW' as const),
    providerTransactionId: overrides.providerTransactionId ?? '75148',
    externalStatus: overrides.externalStatus ?? 'pending',
    externalDepixId: null,
    blockchainTxId: null,
    status: overrides.status ?? ('WAITING_PAYMENT' as const),
    amount: overrides.amount ?? new Prisma.Decimal('30.00'),
    pixCopyPaste: overrides.pixCopyPaste === undefined ? 'pix-copy-paste' : overrides.pixCopyPaste,
    qrCodeData: overrides.qrCodeData === undefined ? 'qr-code-data' : overrides.qrCodeData,
    expiresAt:
      overrides.expiresAt === undefined
        ? new Date('2026-09-24T01:00:00.000Z')
        : overrides.expiresAt,
    paidAt: overrides.paidAt ?? null,
    failureCode: null,
    failureMessage: null,
  };
}

function uncertainRecoveryTransaction(
  overrides: Partial<PaymentProviderTransaction> = {},
): PaymentProviderTransaction {
  const credentialId = overrides.providerCredentialId ?? 'credential-fastflow';
  return {
    provider: 'FASTFLOW',
    providerTransactionId: '193023',
    externalStatus: 'pending',
    externalDepixId: null,
    blockchainTxId: null,
    status: 'WAITING_PAYMENT',
    amount: new Prisma.Decimal('30.00'),
    pixCopyPaste: 'pix-existing-193023',
    qrCodeData: 'qr-existing-193023',
    expiresAt: new Date('2026-12-18T23:03:40.000Z'),
    paidAt: null,
    failureCode: null,
    failureMessage: null,
    externalReference: null,
    environment: 'PRODUCTION',
    providerCredentialId: credentialId,
    providerCredentialFingerprint: `sha256:${credentialId}`,
    providerAccountIdHash: `sha256:account:${credentialId}`,
    createdAt: new Date('2026-12-18T22:33:40.000Z'),
    payerPhone: null,
    ...overrides,
  };
}

function seedLegacyUncertainIntent(
  fake: ReturnType<typeof createFinancePrisma>,
  name = 'MAIQUISON',
) {
  Object.assign(fake.client, { name });
  Object.assign(fake.receivable, {
    amount: new Prisma.Decimal('30.00'),
    status: 'PAGO',
    paidAt: new Date('2026-12-19T00:00:00.000Z'),
  });
  const intent = {
    id: `legacy-${name.toLowerCase()}`,
    receivableId: fake.receivable.id,
    paymentGroupId: null,
    provider: 'MOCK',
    providerEnvironment: null,
    providerTransactionId: null,
    providerExternalReference: null,
    providerCredentialId: null,
    providerCredentialFingerprint: null,
    providerAccountIdHash: null,
    providerApplicationId: null,
    externalStatus: null,
    externalDepixId: null,
    blockchainTxId: null,
    status: 'CREATED',
    amount: new Prisma.Decimal('30.00'),
    pixCopyPaste: null,
    qrCodeData: null,
    expiresAt: new Date('2026-12-18T23:03:40.000Z'),
    paidAt: null,
    lastSyncAt: null,
    failureCode: null,
    failureMessage: null,
    remoteState: null,
    remoteConfirmedAt: null,
    remoteUncertainAt: null,
    remoteLastErrorCode: null,
    remoteLastErrorMessage: null,
    createdAt: new Date('2026-12-18T22:33:40.000Z'),
    updatedAt: new Date('2026-12-18T22:33:40.000Z'),
  };
  fake.paymentIntents.push(intent);
  return intent;
}

function mercadoPagoReconciliationTransaction(
  overrides: Partial<PaymentProviderTransaction> = {},
): PaymentProviderTransaction {
  return {
    provider: 'MERCADO_PAGO',
    providerTransactionId: 'MP-ORDER-RECOVERY-1',
    externalStatus: 'action_required:waiting_transfer',
    externalDepixId: 'MP-PAYMENT-RECOVERY-1',
    blockchainTxId: null,
    status: 'WAITING_PAYMENT',
    amount: new Prisma.Decimal('30.00'),
    pixCopyPaste: 'mercado-pago-recovered-copy-paste',
    qrCodeData: 'mercado-pago-recovered-qr-code',
    expiresAt: new Date('2026-12-01T01:00:00.000Z'),
    paidAt: null,
    failureCode: null,
    failureMessage: null,
    externalReference: 'pix-replace-mp-reservation',
    currency: 'BRL',
    environment: 'TEST',
    paymentMethodId: 'pix',
    paymentMethodType: 'bank_transfer',
    liveMode: false,
    paymentCount: 1,
    orderTotalAmount: new Prisma.Decimal('30.00'),
    orderTotalPaidAmount: new Prisma.Decimal('0.00'),
    countryCode: 'BRA',
    orderStatus: 'action_required',
    orderStatusDetail: 'waiting_transfer',
    paymentStatus: 'action_required',
    paymentStatusDetail: 'waiting_transfer',
    providerCredentialId: '11111111-1111-4111-8111-111111111111',
    providerCredentialFingerprint: 'sha256:credential',
    providerAccountIdHash: 'sha256:account',
    providerApplicationId: 'sandbox-application-1',
    environmentProofExpiresAt: new Date('2099-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

async function createFastFlowWaitingPix(
  service: FinanceService,
  fake: ReturnType<typeof createFinancePrisma>,
) {
  fake.receivable.id = '0699aa7a-23d0-4463-9501-daf92c930bea';
  fake.receivable.amount = new Prisma.Decimal('30.00');
  const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
  Object.assign(fake.paymentIntents[0]!, {
    provider: 'FASTFLOW',
    providerEnvironment: 'PRODUCTION',
    providerCredentialId: 'credential-fastflow',
    providerTransactionId: '75148',
    externalStatus: 'pending',
    amount: new Prisma.Decimal('30.00'),
    pixCopyPaste: 'old-pix-copy-paste',
    qrCodeData: 'old-qr-code-data',
    expiresAt: new Date('2026-09-24T01:00:00.000Z'),
  });
  fake.provider.createPix.mockClear();

  return { ...intent, provider: 'FASTFLOW' as const, providerTransactionId: '75148' };
}

function createFinanceService(fake: ReturnType<typeof createFinancePrisma>) {
  return new FinanceService(
    fake.prisma as never,
    fake.provider,
    fake.credentials as never,
    fake.config as never,
  );
}

function makeManualCharge(fake: ReturnType<typeof createFinancePrisma>, registered = false) {
  Object.assign(fake.receivable, {
    id: 'manual-charge-id',
    clientId: registered ? fake.client.id : null,
    clientReferenceId: null,
    renewalId: null,
    purpose: 'MANUAL_CHARGE',
    description: 'Cobranca avulsa de setup',
    amount: new Prisma.Decimal('75.50'),
    dueDate: parseBusinessDate('2026-10-20'),
    status: 'PENDENTE',
    payerName: registered ? fake.client.name : 'Pagador Avulso',
    payerPhone: registered ? fake.client.phone : '(11) 98888-7777',
    payerPhoneNormalized: registered ? fake.client.phoneNormalized : '5511988887777',
    financialCategoryId: fake.entryCategory.id,
    manualChargeIdempotencyKey: 'manual-key-1',
    paidAt: null,
    canceledAt: null,
    cancelReason: null,
  });
}

type SummaryReceivable = {
  amount: Prisma.Decimal;
  client: { name: string };
  clientId: string;
  clientReference: { reference: string };
  clientReferenceId: string;
  description: string;
  dueDate: Date;
  payerName?: string | null;
  payerPhoneNormalized?: string | null;
  status: 'PENDENTE' | 'PAGO' | 'CANCELADO';
};

type SummaryFinancialTransaction = {
  amount: Prisma.Decimal;
  client?: { name: string } | null;
  clientId: string | null;
  clientReference?: { reference: string } | null;
  clientReferenceId: string | null;
  description: string;
  notes: string | null;
  origin: 'RECEIVABLE_PAYMENT' | 'MANUAL' | 'LEGACY_IMPORT';
  transactionDate: Date;
  type: 'ENTRADA' | 'SAIDA';
};

function createReceivablesSummaryPrisma(
  receivables: SummaryReceivable[],
  transactions: SummaryFinancialTransaction[] = [],
) {
  const matchesStringFilter = (value: string, filter: { contains: string }) =>
    value.toLocaleLowerCase().includes(filter.contains.toLocaleLowerCase());
  const matchesDateFilter = (value: Date, filter: { gte?: Date; lte?: Date; lt?: Date }) => {
    const time = value.getTime();

    if (filter.gte && time < filter.gte.getTime()) return false;
    if (filter.lte && time > filter.lte.getTime()) return false;
    if (filter.lt && time >= filter.lt.getTime()) return false;
    return true;
  };
  const matchesWhere = (receivable: SummaryReceivable, where: Record<string, unknown>): boolean => {
    if (Array.isArray(where.AND)) {
      return where.AND.every((item) => matchesWhere(receivable, item as Record<string, unknown>));
    }

    if (Array.isArray(where.OR)) {
      return where.OR.some((item) => matchesWhere(receivable, item as Record<string, unknown>));
    }

    if (where.clientId && receivable.clientId !== where.clientId) return false;
    if (where.clientReferenceId && receivable.clientReferenceId !== where.clientReferenceId) {
      return false;
    }
    if (where.status && receivable.status !== where.status) return false;
    if (where.dueDate) {
      const dueDate = where.dueDate;

      if (dueDate instanceof Date && receivable.dueDate.getTime() !== dueDate.getTime()) {
        return false;
      }
      if (!(dueDate instanceof Date) && !matchesDateFilter(receivable.dueDate, dueDate)) {
        return false;
      }
    }
    if (where.description) {
      const filter = where.description as { contains: string };
      if (!matchesStringFilter(receivable.description, filter)) return false;
    }
    if (where.payerName) {
      const filter = where.payerName as { contains: string };
      if (!matchesStringFilter(receivable.payerName ?? '', filter)) return false;
    }
    if (where.payerPhoneNormalized) {
      const filter = where.payerPhoneNormalized as { contains: string };
      if (!matchesStringFilter(receivable.payerPhoneNormalized ?? '', filter)) return false;
    }
    if (where.client) {
      const clientWhere = where.client as { name?: { contains: string } };
      if (clientWhere.name && !matchesStringFilter(receivable.client.name, clientWhere.name)) {
        return false;
      }
    }
    if (where.clientReference) {
      const referenceWhere = where.clientReference as { reference?: { contains: string } };
      if (
        referenceWhere.reference &&
        !matchesStringFilter(receivable.clientReference.reference, referenceWhere.reference)
      ) {
        return false;
      }
    }

    return true;
  };
  const matchesTransactionWhere = (
    transaction: SummaryFinancialTransaction,
    where: Record<string, unknown>,
  ): boolean => {
    if (where.type && transaction.type !== where.type) return false;
    if (where.origin && transaction.origin !== where.origin) return false;
    if (where.clientId && transaction.clientId !== where.clientId) return false;
    if (where.clientReferenceId && transaction.clientReferenceId !== where.clientReferenceId) {
      return false;
    }
    if (where.transactionDate) {
      const transactionDate = where.transactionDate;

      if (
        transactionDate instanceof Date &&
        transaction.transactionDate.getTime() !== transactionDate.getTime()
      ) {
        return false;
      }
      if (
        !(transactionDate instanceof Date) &&
        !matchesDateFilter(transaction.transactionDate, transactionDate)
      ) {
        return false;
      }
    }
    if (Array.isArray(where.OR)) {
      return where.OR.some((item) =>
        matchesTransactionWhere(transaction, item as Record<string, unknown>),
      );
    }
    if (where.description) {
      const filter = where.description as { contains: string };
      if (!matchesStringFilter(transaction.description, filter)) return false;
    }
    if (where.notes) {
      const filter = where.notes as { contains: string };
      if (!transaction.notes || !matchesStringFilter(transaction.notes, filter)) return false;
    }
    if (where.client) {
      const clientWhere = where.client as { name?: { contains: string } };
      if (
        clientWhere.name &&
        (!transaction.client || !matchesStringFilter(transaction.client.name, clientWhere.name))
      ) {
        return false;
      }
    }
    if (where.clientReference) {
      const referenceWhere = where.clientReference as { reference?: { contains: string } };
      if (
        referenceWhere.reference &&
        (!transaction.clientReference ||
          !matchesStringFilter(transaction.clientReference.reference, referenceWhere.reference))
      ) {
        return false;
      }
    }

    return true;
  };

  const receivable = {
    aggregate: vi.fn(({ where }: { where: Record<string, unknown> }) => {
      const amount = receivables
        .filter((item) => matchesWhere(item, where))
        .reduce((total, item) => total.add(item.amount), new Prisma.Decimal('0.00'));

      return Promise.resolve({ _sum: { amount } });
    }),
  };

  return {
    receivable,
    financialTransaction: {
      aggregate: vi.fn(({ where }: { where: Record<string, unknown> }) => {
        const amount = transactions
          .filter((item) => matchesTransactionWhere(item, where))
          .reduce((total, item) => total.add(item.amount), new Prisma.Decimal('0.00'));

        return Promise.resolve({ _sum: { amount } });
      }),
    },
    $transaction: <T>(items: Array<Promise<T>>) => Promise.all(items),
  };
}

type ListReceivableFixture = SummaryReceivable & {
  createdAt?: Date;
  id: string;
  paidAt?: Date | null;
};

type ListTransactionFixture = SummaryFinancialTransaction & {
  category?: TestCategory;
  createdAt?: Date;
  id: string;
  paymentMethod?: 'PIX' | 'BOLETO' | 'CARTAO' | 'TRANSFERENCIA' | null;
  receivableId?: string | null;
  updatedAt?: Date;
};

function createListReceivablesPrisma(
  receivables: ListReceivableFixture[],
  transactions: ListTransactionFixture[],
) {
  const category = {
    active: true,
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Receita histórica',
    type: 'ENTRADA' as const,
  };
  const plan = {
    active: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    defaultValue: new Prisma.Decimal('35.00'),
    durationMonths: 1,
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Mensal',
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  const matchesStringFilter = (value: string, filter: { contains: string }) =>
    value.toLocaleLowerCase().includes(filter.contains.toLocaleLowerCase());
  const matchesDateFilter = (value: Date, filter: { gte?: Date; lte?: Date; lt?: Date }) => {
    const time = value.getTime();

    if (filter.gte && time < filter.gte.getTime()) return false;
    if (filter.lte && time > filter.lte.getTime()) return false;
    if (filter.lt && time >= filter.lt.getTime()) return false;
    return true;
  };
  const matchesReceivableWhere = (
    receivable: ListReceivableFixture,
    where: Record<string, unknown>,
  ): boolean => {
    if (Array.isArray(where.AND)) {
      return where.AND.every((item) =>
        matchesReceivableWhere(receivable, item as Record<string, unknown>),
      );
    }

    if (where.clientId && receivable.clientId !== where.clientId) return false;
    if (where.clientReferenceId && receivable.clientReferenceId !== where.clientReferenceId) {
      return false;
    }
    if (where.status && receivable.status !== where.status) return false;
    if (where.dueDate) {
      const dueDate = where.dueDate;

      if (dueDate instanceof Date && receivable.dueDate.getTime() !== dueDate.getTime()) {
        return false;
      }
      if (!(dueDate instanceof Date) && !matchesDateFilter(receivable.dueDate, dueDate)) {
        return false;
      }
    }
    if (where.description) {
      const filter = where.description as { contains: string };
      if (!matchesStringFilter(receivable.description, filter)) return false;
    }
    if (where.client) {
      const clientWhere = where.client as { name?: { contains: string } };
      if (clientWhere.name && !matchesStringFilter(receivable.client.name, clientWhere.name)) {
        return false;
      }
    }
    if (where.clientReference) {
      const referenceWhere = where.clientReference as { reference?: { contains: string } };
      if (
        referenceWhere.reference &&
        !matchesStringFilter(receivable.clientReference.reference, referenceWhere.reference)
      ) {
        return false;
      }
    }
    if (Array.isArray(where.OR)) {
      return where.OR.some((item) =>
        matchesReceivableWhere(receivable, item as Record<string, unknown>),
      );
    }

    return true;
  };
  const matchesTransactionWhere = (
    transaction: ListTransactionFixture,
    where: Record<string, unknown>,
  ): boolean => {
    if (where.type && transaction.type !== where.type) return false;
    if (where.origin && transaction.origin !== where.origin) return false;
    if (where.clientId && transaction.clientId !== where.clientId) return false;
    if (where.clientReferenceId && transaction.clientReferenceId !== where.clientReferenceId) {
      return false;
    }
    if (where.transactionDate) {
      const transactionDate = where.transactionDate;

      if (
        transactionDate instanceof Date &&
        transaction.transactionDate.getTime() !== transactionDate.getTime()
      ) {
        return false;
      }
      if (
        !(transactionDate instanceof Date) &&
        !matchesDateFilter(transaction.transactionDate, transactionDate)
      ) {
        return false;
      }
    }
    if (where.description) {
      const filter = where.description as { contains: string };
      if (!matchesStringFilter(transaction.description, filter)) return false;
    }
    if (where.notes) {
      const filter = where.notes as { contains: string };
      if (!transaction.notes || !matchesStringFilter(transaction.notes, filter)) return false;
    }
    if (where.client) {
      const clientWhere = where.client as { name?: { contains: string } };
      if (
        clientWhere.name &&
        (!transaction.client || !matchesStringFilter(transaction.client.name, clientWhere.name))
      ) {
        return false;
      }
    }
    if (where.clientReference) {
      const referenceWhere = where.clientReference as { reference?: { contains: string } };
      if (
        referenceWhere.reference &&
        (!transaction.clientReference ||
          !matchesStringFilter(transaction.clientReference.reference, referenceWhere.reference))
      ) {
        return false;
      }
    }
    if (Array.isArray(where.OR)) {
      return where.OR.some((item) =>
        matchesTransactionWhere(transaction, item as Record<string, unknown>),
      );
    }

    return true;
  };
  const receivableWithRelations = (receivable: ListReceivableFixture) => ({
    ...receivable,
    cancelReason: null,
    canceledAt: null,
    createdAt: receivable.createdAt ?? new Date('2026-09-01T00:00:00.000Z'),
    paidAt: receivable.paidAt ?? (receivable.status === 'PAGO' ? receivable.dueDate : null),
    paymentIntents: [],
    paymentTransaction: null,
    purpose: 'RENEWAL',
    renewal: null,
    updatedAt: receivable.createdAt ?? new Date('2026-09-01T00:00:00.000Z'),
    client: {
      id: receivable.clientId,
      name: receivable.client.name,
      reference: receivable.clientReference.reference,
    },
    clientReference: {
      id: receivable.clientReferenceId,
      reference: receivable.clientReference.reference,
      status: 'ATIVO',
      plan,
    },
  });
  const transactionWithRelations = (transaction: ListTransactionFixture) => ({
    ...transaction,
    category: transaction.category ?? category,
    categoryId: transaction.category?.id ?? category.id,
    createdAt: transaction.createdAt ?? new Date('2026-09-01T00:00:00.000Z'),
    createdByUserId: null,
    paymentGroupId: null,
    paymentMethod: transaction.paymentMethod ?? 'PIX',
    receivable: null,
    receivableId: transaction.receivableId ?? null,
    updatedAt:
      transaction.updatedAt ?? transaction.createdAt ?? new Date('2026-09-01T00:00:00.000Z'),
    client: transaction.client
      ? {
          id: transaction.clientId,
          name: transaction.client.name,
          reference: transaction.clientReference?.reference ?? 'REF',
        }
      : null,
    clientReference: transaction.clientReference
      ? {
          id: transaction.clientReferenceId,
          reference: transaction.clientReference.reference,
          status: 'ATIVO',
        }
      : null,
  });
  const sortByDateCreatedId = <T extends { createdAt?: Date; id: string }>(
    items: T[],
    dateKey: keyof T,
    direction: 'asc' | 'desc' = 'desc',
  ) =>
    [...items].sort((a, b) => {
      const dateDiff =
        direction === 'asc'
          ? (a[dateKey] as Date).getTime() - (b[dateKey] as Date).getTime()
          : (b[dateKey] as Date).getTime() - (a[dateKey] as Date).getTime();
      if (dateDiff !== 0) return dateDiff;
      const createdAtDiff =
        direction === 'asc'
          ? (a.createdAt ?? new Date('2026-09-01T00:00:00.000Z')).getTime() -
            (b.createdAt ?? new Date('2026-09-01T00:00:00.000Z')).getTime()
          : (b.createdAt ?? new Date('2026-09-01T00:00:00.000Z')).getTime() -
            (a.createdAt ?? new Date('2026-09-01T00:00:00.000Z')).getTime();
      if (createdAtDiff !== 0) return createdAtDiff;
      return a.id.localeCompare(b.id);
    });

  const dateSortDirection = (orderBy: unknown, key: string): 'asc' | 'desc' => {
    if (!Array.isArray(orderBy)) return 'desc';

    const dateOrder = orderBy.find(
      (item): item is Record<string, 'asc' | 'desc'> =>
        typeof item === 'object' && item !== null && key in item,
    );

    return dateOrder?.[key] === 'asc' ? 'asc' : 'desc';
  };

  return {
    receivable: {
      count: vi.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(receivables.filter((item) => matchesReceivableWhere(item, where)).length),
      ),
      findMany: vi.fn(
        ({
          orderBy,
          where,
          take,
        }: {
          orderBy?: unknown;
          take?: number;
          where: Record<string, unknown>;
        }) =>
          Promise.resolve(
            sortByDateCreatedId(
              receivables.filter((item) => matchesReceivableWhere(item, where)),
              'dueDate',
              dateSortDirection(orderBy, 'dueDate'),
            )
              .slice(0, take)
              .map(receivableWithRelations),
          ),
      ),
    },
    financialTransaction: {
      count: vi.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(transactions.filter((item) => matchesTransactionWhere(item, where)).length),
      ),
      findMany: vi.fn(
        ({
          orderBy,
          where,
          take,
        }: {
          orderBy?: unknown;
          take?: number;
          where: Record<string, unknown>;
        }) =>
          Promise.resolve(
            sortByDateCreatedId(
              transactions.filter((item) => matchesTransactionWhere(item, where)),
              'transactionDate',
              dateSortDirection(orderBy, 'transactionDate'),
            )
              .slice(0, take)
              .map(transactionWithRelations),
          ),
      ),
    },
    $transaction: <T>(items: Array<Promise<T>>) => Promise.all(items),
  };
}

function receivableFixture(overrides: Partial<ListReceivableFixture>): ListReceivableFixture {
  const id = overrides.id ?? 'receivable-fixture';
  const clientId = overrides.clientId ?? 'client-a';
  const clientReferenceId = overrides.clientReferenceId ?? 'ref-a';

  return {
    amount: new Prisma.Decimal('10.00'),
    client: { name: 'Cliente A' },
    clientId,
    clientReference: { reference: 'REF-A' },
    clientReferenceId,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    description: id,
    dueDate: parseBusinessDate('2026-09-10'),
    id,
    status: 'PAGO',
    ...overrides,
  };
}

function legacyTransactionFixture(
  overrides: Partial<ListTransactionFixture>,
): ListTransactionFixture {
  const id = overrides.id ?? 'legacy-fixture';
  const clientId = overrides.clientId ?? 'client-a';
  const clientReferenceId = overrides.clientReferenceId ?? 'ref-a';

  return {
    amount: new Prisma.Decimal('10.00'),
    client: { name: 'Cliente A' },
    clientId,
    clientReference: { reference: 'REF-A' },
    clientReferenceId,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    description: id,
    id,
    notes: null,
    origin: 'LEGACY_IMPORT',
    paymentMethod: 'PIX',
    transactionDate: parseBusinessDate('2026-09-10'),
    type: 'ENTRADA',
    ...overrides,
  };
}

type SummaryPaymentIntent = {
  id: string;
  receivableClientId?: string | null;
  paymentGroupClientId?: string | null;
  status: string;
};

function createPaymentIntentsSummaryPrisma(paymentIntents: SummaryPaymentIntent[]) {
  return {
    paymentIntent: {
      count: vi.fn(
        ({
          where,
        }: {
          where: {
            OR: Array<{
              receivable?: { clientId: string };
              paymentGroup?: { clientId: string };
            }>;
          };
        }) => {
          const total = paymentIntents.filter((intent) =>
            where.OR.some((filter) => {
              if (filter.receivable)
                return intent.receivableClientId === filter.receivable.clientId;
              if (filter.paymentGroup) {
                return intent.paymentGroupClientId === filter.paymentGroup.clientId;
              }
              return false;
            }),
          ).length;

          return Promise.resolve(total);
        },
      ),
    },
  };
}

function createCycleRecorder(fake: ReturnType<typeof createFinancePrisma>) {
  const nextReceivables: Array<Record<string, unknown>> = [];
  const cycle = {
    ensureCurrentCycleReceivable: vi.fn().mockImplementation((clientReferenceId: string) => {
      const receivable = {
        clientReferenceId,
        purpose: 'RENEWAL',
        dueDate: fake.clientReference.dueDate,
        amount: fake.clientReference.recurringValue,
        status: 'PENDENTE',
      };
      nextReceivables.push(receivable);
      return Promise.resolve({ action: 'created', receivable });
    }),
  };

  return { cycle, nextReceivables };
}

function createReferralQualificationDouble(
  status: 'PENDING' | 'QUALIFIED' | 'REWARDED' | 'CANCELED' = 'PENDING',
) {
  const referral = {
    id: 'referral-1',
    status,
    qualifiedAt:
      status === 'QUALIFIED' || status === 'REWARDED' ? new Date('2026-09-01T00:00:00.000Z') : null,
  };
  const referrals = {
    qualifyAfterInitialActivation: vi.fn(() => {
      if (referral.status !== 'PENDING') {
        return Promise.resolve(null);
      }

      referral.status = 'QUALIFIED';
      referral.qualifiedAt = new Date('2026-09-15T00:00:00.000Z');
      return Promise.resolve(referral);
    }),
  };

  return { referral, referrals };
}

function createGroupedFinancePrisma(options: { rollbackOnError?: boolean } = {}) {
  const rollbackOnError = options.rollbackOnError ?? true;
  const entryCategory = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Renovação',
    type: 'ENTRADA' as const,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const activationCategory = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Ativação',
    type: 'ENTRADA' as const,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const client = {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Cliente Agrupado',
    phone: '(44) 99999-9999',
    phoneNormalized: '5544999999999',
    email: null,
    reference: 'AGR-001',
    planId: '55555555-5555-4555-8555-555555555555',
    recurringValue: new Prisma.Decimal('30.00'),
    dueDate: parseBusinessDate('2026-09-20'),
    billingAnchorDay: 20,
    billingNoticeDays: 5,
    preferredPixProvider: null as PaymentProviderCode | null,
    notes: null,
    status: 'ATIVO' as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const otherClient = {
    ...client,
    id: '44444444-4444-4444-8444-444444444445',
    reference: 'AGR-002',
  };
  const plans = [
    { id: '55555555-5555-4555-8555-555555555551', name: 'Mensal', durationMonths: 1 },
    { id: '55555555-5555-4555-8555-555555555552', name: 'Bimestral', durationMonths: 2 },
    { id: '55555555-5555-4555-8555-555555555553', name: 'Trimestral', durationMonths: 3 },
  ].map((plan) => ({
    ...plan,
    defaultValue: new Prisma.Decimal('30.00'),
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
  const references = [
    {
      id: '99999999-9999-4999-8999-999999999991',
      clientId: client.id,
      reference: 'ref-01',
      planId: plans[0]!.id,
      recurringValue: new Prisma.Decimal('30.00'),
      dueDate: parseBusinessDate('2026-09-20'),
      billingAnchorDay: 20,
      plan: plans[0]!,
    },
    {
      id: '99999999-9999-4999-8999-999999999992',
      clientId: client.id,
      reference: 'ref-02',
      planId: plans[1]!.id,
      recurringValue: new Prisma.Decimal('40.00'),
      dueDate: parseBusinessDate('2026-09-25'),
      billingAnchorDay: 25,
      plan: plans[1]!,
    },
    {
      id: '99999999-9999-4999-8999-999999999993',
      clientId: client.id,
      reference: 'ref-03',
      planId: plans[2]!.id,
      recurringValue: new Prisma.Decimal('50.00'),
      dueDate: parseBusinessDate('2026-09-20'),
      billingAnchorDay: 20,
      plan: plans[2]!,
    },
  ].map((reference) => ({
    billingNoticeDays: 5,
    notes: null,
    status: 'ATIVO' as const,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...reference,
  }));
  const receivables = [
    { id: '77777777-7777-4777-8777-777777777771', amount: '30.00', reference: references[0]! },
    { id: '77777777-7777-4777-8777-777777777772', amount: '40.00', reference: references[1]! },
    { id: '77777777-7777-4777-8777-777777777773', amount: '50.00', reference: references[2]! },
  ].map((item) => ({
    id: item.id,
    clientId: client.id,
    clientReferenceId: item.reference.id,
    renewalId: null,
    purpose: 'RENEWAL' as const,
    description: `Renovacao - ${item.reference.reference}`,
    amount: new Prisma.Decimal(item.amount),
    dueDate: item.reference.dueDate,
    status: 'PENDENTE',
    paidAt: null as Date | null,
    canceledAt: null as Date | null,
    cancelReason: null as string | null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
  const transactions: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];
  const paymentGroups: Array<Record<string, unknown>> = [];
  const paymentIntents: Array<Record<string, unknown>> = [];
  const acquireAdvisoryLock = createAdvisoryLockSimulator();
  const lockContext = new AsyncLocalStorage<Array<() => void>>();
  const executeRawUnsafe = vi.fn(async (_query: string, ...values: unknown[]) => {
    await acquireAdvisoryLock(String(values[0]), lockContext.getStore() ?? []);
    return 0;
  });
  let failTransactionAt = 0;

  const decorateReceivable = (receivable: (typeof receivables)[number]) => {
    const reference = references.find((item) => item.id === receivable.clientReferenceId)!;
    const targetClient = receivable.clientId === client.id ? client : otherClient;

    return {
      ...receivable,
      client: targetClient,
      clientReference: reference,
      paymentTransaction:
        transactions.find((transaction) => transaction.receivableId === receivable.id) ?? null,
      paymentIntents: paymentIntents.filter((intent) => intent.receivableId === receivable.id),
    };
  };

  const tx = {
    $executeRawUnsafe: executeRawUnsafe,
    financialCategory: {
      findFirst: ({
        where,
      }: {
        where: {
          active?: boolean;
          name?: string | { equals: string; mode?: 'insensitive' };
          type?: string;
        };
      }) =>
        Promise.resolve(
          [entryCategory, activationCategory].find((category) =>
            categoryMatchesWhere(category, where),
          ) ?? null,
        ),
    },
    receivable: {
      findMany: ({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          receivables
            .filter((receivable) => where.id.in.includes(receivable.id))
            .map(decorateReceivable),
        ),
      findUnique: ({ where }: { where: { id: string } }) => {
        const receivable = receivables.find((item) => item.id === where.id);
        return Promise.resolve(receivable ? decorateReceivable(receivable) : null);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<(typeof receivables)[number]>;
      }) => {
        const receivable = receivables.find((item) => item.id === where.id);
        if (!receivable) throw new Error('Receivable not found');
        Object.assign(receivable, data);
        return Promise.resolve(decorateReceivable(receivable));
      },
    },
    paymentGroup: {
      create: ({
        data,
      }: {
        data: Record<string, unknown> & {
          items: { create: Array<Record<string, unknown>> };
        };
      }) => {
        const group = {
          id: `payment-group-${paymentGroups.length + 1}`,
          createdAt: new Date('2026-09-20T00:00:00.000Z'),
          updatedAt: new Date('2026-09-20T00:00:00.000Z'),
          ...data,
          items: data.items.create.map((item: Record<string, unknown>, index: number) => ({
            id: `payment-group-item-${paymentGroups.length + 1}-${index + 1}`,
            paymentGroupId: `payment-group-${paymentGroups.length + 1}`,
            createdAt: new Date('2026-09-20T00:00:00.000Z'),
            ...item,
          })),
        };
        paymentGroups.push(group);
        return Promise.resolve(group);
      },
      findUnique: ({ where }: { where: { id: string } }) => {
        const group = paymentGroups.find((item) => item.id === where.id);
        if (!group) return Promise.resolve(null);

        return Promise.resolve({
          ...group,
          items: (group.items as Array<Record<string, unknown>>).map((item) => ({
            ...item,
            receivable: decorateReceivable(
              receivables.find((receivable) => receivable.id === item.receivableId)!,
            ),
          })),
        });
      },
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const group = paymentGroups.find((item) => item.id === where.id);
        if (!group) throw new Error('Payment group not found');
        Object.assign(group, data, { updatedAt: new Date('2026-09-20T00:01:00.000Z') });
        return Promise.resolve(group);
      },
    },
    paymentIntent: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        const intent = {
          id: `intent-${paymentIntents.length + 1}`,
          receivableId: null,
          paymentGroupId: null,
          createdAt: new Date('2026-09-20T00:00:00.000Z'),
          updatedAt: new Date('2026-09-20T00:00:00.000Z'),
          paidAt: null,
          lastSyncAt: null,
          failureCode: null,
          failureMessage: null,
          ...data,
        };
        paymentIntents.push(intent);
        return Promise.resolve(intent);
      },
      findFirst: ({
        where,
      }: {
        where: {
          status: { in: string[] };
          receivableId?: { in: string[] };
          OR?: Array<{ receivableId?: { in: string[] } }>;
        };
      }) => {
        const directIds = where.receivableId?.in ?? [];
        const ids = directIds.length ? directIds : (where.OR?.[0]?.receivableId?.in ?? []);
        const found = paymentIntents.find((intent) => {
          const status = String(intent.status);
          const receivableId = typeof intent.receivableId === 'string' ? intent.receivableId : null;
          const paymentGroupId =
            typeof intent.paymentGroupId === 'string' ? intent.paymentGroupId : null;

          if (!where.status.in.includes(status)) return false;
          if (receivableId && ids.includes(receivableId)) return true;
          if (directIds.length) return false;
          const group = paymentGroups.find((item) => item.id === paymentGroupId);
          return (group?.items as Array<Record<string, unknown>> | undefined)?.some(
            (item) => typeof item.receivableId === 'string' && ids.includes(item.receivableId),
          );
        });

        if (!found) return Promise.resolve(null);

        const receivable =
          typeof found.receivableId === 'string'
            ? receivables.find((item) => item.id === found.receivableId)
            : null;
        const group =
          typeof found.paymentGroupId === 'string'
            ? paymentGroups.find((item) => item.id === found.paymentGroupId)
            : null;

        return Promise.resolve({
          ...found,
          receivable: receivable ? decorateReceivable(receivable) : null,
          paymentGroup: group
            ? {
                ...group,
                items: (group.items as Array<Record<string, unknown>>).map((item) => ({
                  ...item,
                  receivable: decorateReceivable(
                    receivables.find((receivable) => receivable.id === item.receivableId)!,
                  ),
                })),
              }
            : null,
        });
      },
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(paymentIntents.find((intent) => intent.id === where.id) ?? null),
      findUniqueOrThrow: ({ where }: { where: { id: string } }) => {
        const intent = paymentIntents.find((item) => item.id === where.id);
        if (!intent) throw new Error('Intent not found');
        return Promise.resolve(intent);
      },
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const intent = paymentIntents.find((item) => item.id === where.id);
        if (!intent) throw new Error('Intent not found');
        Object.assign(intent, data, { updatedAt: new Date('2026-09-20T00:01:00.000Z') });
        return Promise.resolve(intent);
      },
      updateMany: ({
        where,
        data,
      }: {
        where: { id: string; status?: { not: string } };
        data: Record<string, unknown>;
      }) => {
        const intent = paymentIntents.find((item) => item.id === where.id);
        if (!intent || (where.status?.not && intent.status === where.status.not)) {
          return Promise.resolve({ count: 0 });
        }
        Object.assign(intent, data, { updatedAt: new Date('2026-09-20T00:01:00.000Z') });
        return Promise.resolve({ count: 1 });
      },
    },
    financialTransaction: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        if (failTransactionAt && transactions.length + 1 === failTransactionAt) {
          throw new Error('forced grouped rollback');
        }
        if (
          data.receivableId &&
          transactions.some((transaction) => transaction.receivableId === data.receivableId)
        ) {
          throw new ConflictException('duplicate receivable transaction');
        }
        const transaction = {
          id: `transaction-${transactions.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        transactions.push(transaction);
        return Promise.resolve(transaction);
      },
    },
    clientReference: {
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const reference = references.find((item) => item.id === where.id);
        if (!reference) throw new Error('Reference not found');
        Object.assign(reference, data);
        return Promise.resolve(reference);
      },
    },
    clientEvent: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        events.push(data);
        return Promise.resolve(data);
      },
      findFirst: ({
        where,
      }: {
        where: { clientId: string; type: string; metadata?: { path: string[]; equals: unknown } };
      }) => {
        const metadataPath = where.metadata?.path[0];
        return Promise.resolve(
          events.find((event) => {
            const metadata =
              typeof event.metadata === 'object' && event.metadata !== null
                ? (event.metadata as Record<string, unknown>)
                : null;

            return (
              event.clientId === where.clientId &&
              event.type === where.type &&
              (!metadataPath || metadata?.[metadataPath] === where.metadata?.equals)
            );
          }) ?? null,
        );
      },
    },
    messageDispatch: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    receivableAuditEvent: {
      findFirst: ({
        where,
      }: {
        where: {
          eventType?: string;
          metadata?: { path: string[]; equals: unknown };
          receivableId?: string;
        };
      }) => {
        const metadataKey = where.metadata?.path[0];
        return Promise.resolve(
          auditEvents.find((event) => {
            const metadata =
              typeof event.metadata === 'object' && event.metadata !== null
                ? (event.metadata as Record<string, unknown>)
                : null;

            return (
              (where.receivableId === undefined || event.receivableId === where.receivableId) &&
              (where.eventType === undefined || event.eventType === where.eventType) &&
              (!metadataKey || metadata?.[metadataKey] === where.metadata?.equals)
            );
          }) ?? null,
        );
      },
      create: ({ data }: { data: Record<string, unknown> }) => {
        const event = {
          id: `audit-${auditEvents.length + 1}`,
          createdAt: new Date('2026-09-20T00:00:00.000Z'),
          ...data,
        };
        auditEvents.push(event);
        return Promise.resolve(event);
      },
    },
  };
  const prisma = {
    ...tx,
    $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => {
      const releaseLocks: Array<() => void> = [];
      const snapshots = {
        receivables: receivables.map((receivable) => ({ ...receivable })),
        references: references.map((reference) => ({ ...reference })),
        transactions: transactions.map((transaction) => ({ ...transaction })),
        events: events.map((event) => ({ ...event })),
        auditEvents: auditEvents.map((event) => ({ ...event })),
        paymentGroups: paymentGroups.map((group) => ({
          ...group,
          items: Array.isArray(group.items)
            ? group.items.map((item: Record<string, unknown>) => ({ ...item }))
            : group.items,
        })),
        paymentIntents: paymentIntents.map((intent) => ({ ...intent })),
      };
      return lockContext.run(releaseLocks, async () => {
        try {
          return await callback(tx);
        } catch (error) {
          if (rollbackOnError) {
            receivables.splice(
              0,
              receivables.length,
              ...(snapshots.receivables as typeof receivables),
            );
            references.splice(0, references.length, ...(snapshots.references as typeof references));
            transactions.splice(0, transactions.length, ...snapshots.transactions);
            events.splice(0, events.length, ...snapshots.events);
            auditEvents.splice(0, auditEvents.length, ...snapshots.auditEvents);
            paymentGroups.splice(0, paymentGroups.length, ...snapshots.paymentGroups);
            paymentIntents.splice(0, paymentIntents.length, ...snapshots.paymentIntents);
          }
          throw error;
        } finally {
          releaseLocks.reverse().forEach((release) => release());
        }
      });
    },
  };
  const provider = {
    createPix: vi.fn((input: { amount: Prisma.Decimal }) =>
      Promise.resolve({
        provider: 'MOCK' as const,
        providerTransactionId: `group-provider-${paymentIntents.length + 1}`,
        externalStatus: 'pending',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'WAITING_PAYMENT' as const,
        amount: input.amount,
        pixCopyPaste: `MOCK-GROUP|${input.amount.toFixed(2)}`,
        qrCodeData: null,
        expiresAt: new Date('2026-09-20T00:30:00.000Z'),
      }),
    ),
    getPixStatus: vi.fn(),
    getPixTransaction: vi.fn(),
    cancelPix: vi.fn(),
    markPixPaid: vi.fn(),
  };
  const recovery = {
    cancelActiveForReceivable: vi.fn().mockResolvedValue(undefined),
  };
  const nextReceivables: Array<Record<string, unknown>> = [];
  const cycle = {
    ensureCurrentCycleReceivable: vi.fn().mockImplementation((clientReferenceId: string) => {
      const reference = references.find((item) => item.id === clientReferenceId)!;
      const receivable = {
        clientReferenceId,
        purpose: 'RENEWAL',
        dueDate: reference.dueDate,
        amount: reference.recurringValue,
        status: 'PENDENTE',
      };
      nextReceivables.push(receivable);
      return Promise.resolve({ action: 'created', receivable });
    }),
  };

  return {
    client,
    otherClient,
    references,
    receivables,
    transactions,
    events,
    auditEvents,
    paymentGroups,
    paymentIntents,
    nextReceivables,
    prisma,
    provider,
    credentials: {
      ensureEligiblePixCreationProvider: vi.fn().mockResolvedValue(undefined),
    },
    config: {
      get: vi.fn((key: string): string | undefined => new Map<string, string>().get(key)),
    },
    cycle,
    recovery,
    setFailTransactionAt: (index: number) => {
      failTransactionAt = index;
    },
  };
}

describe('FinanceService', () => {
  it.each([
    [
      'canonical international identity',
      { phone: '+1 (407) 639-0665', phoneNormalized: '14076390665', phoneE164: '+14076390665' },
    ],
    [
      'legacy-corrupted international identity',
      { phone: '+1 (407) 639-0665', phoneNormalized: '5514076390665', phoneE164: null },
    ],
  ])('blocks PIX creation for a %s before calling the provider', async (_label, phoneOverrides) => {
    const fake = createFinancePrisma();
    Object.assign(fake.client, phoneOverrides);
    const service = createFinanceService(fake);

    await expect(service.createReceivablePix(fake.receivable.id, actorUserId)).rejects.toThrow(
      'internacional',
    );

    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it.each([
    ['EUA', '+1 (407) 639-0665', '14076390665', '+14076390665'],
    ['Portugal', '+351 912 345 678', '351912345678', '+351912345678'],
    ['Emirados Arabes', '+971 50 123 4567', '971501234567', '+971501234567'],
    ['Reino Unido', '+44 7911 123456', '447911123456', '+447911123456'],
  ])(
    'creates an authenticated manual PIX for a proven %s identity without fabricating DDI 55',
    async (_country, phone, phoneNormalized, phoneE164) => {
      const fake = createFinancePrisma();
      Object.assign(fake.client, { phone, phoneNormalized, phoneE164 });
      const service = createFinanceService(fake);

      const intent = await service.createReceivablePix(
        fake.receivable.id,
        actorUserId,
        {},
        { allowInternationalManual: true },
      );

      expect(intent).toMatchObject({ receivableId: fake.receivable.id });
      const providerInput = fake.provider.createPix.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(providerInput).not.toHaveProperty('payerPhone');
      expect(providerInput.clientName).toBe(fake.client.name);
      expect(fake.paymentIntents).toHaveLength(1);
      expect(fake.receivable.status).toBe('PENDENTE');
      expect(fake.transactions).toHaveLength(0);
    },
  );

  it('keeps manual international PIX blocked without explicit authenticated authorization', async () => {
    const fake = createFinancePrisma();
    Object.assign(fake.client, {
      phone: '+1 (407) 639-0665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
    fake.config.get.mockReturnValue('true');
    const service = createFinanceService(fake);

    await expect(service.createReceivablePix(fake.receivable.id, actorUserId)).rejects.toThrow(
      'internacional',
    );
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it('rejects empty or whitespace-only financial category names', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(fake.prisma as never, {} as never, {} as never, {} as never);

    for (const name of ['', ' ', '  ', '\t', '\n']) {
      await expect(service.createCategory({ name, type: 'ENTRADA' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });

  it('trims financial category names before persisting', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(fake.prisma as never, {} as never, {} as never, {} as never);

    await expect(
      service.createCategory({ name: ' Marketing ', type: 'SAIDA' }),
    ).resolves.toMatchObject({
      name: 'Marketing',
      type: 'SAIDA',
    });
  });

  it('keeps max length validation for financial category names', () => {
    const dto = plainToInstance(CreateFinancialCategoryDto, {
      name: 'x'.repeat(121),
      type: 'ENTRADA',
    });

    const errors = validateSync(dto);

    expect(errors.some((error) => error.property === 'name')).toBe(true);
    expect(JSON.stringify(errors)).toContain('Nome da categoria muito longo.');
  });

  it('rejects normalized duplicate category names inside the same type', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(fake.prisma as never, {} as never, {} as never, {} as never);

    await service.createCategory({ name: 'Compra', type: 'SAIDA' });

    await expect(service.createCategory({ name: ' compra ', type: 'SAIDA' })).rejects.toThrow(
      'Ja existe uma categoria com este nome.',
    );
  });

  it('rejects normalized duplicate names when the existing category is inactive', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(fake.prisma as never, {} as never, {} as never, {} as never);

    const category = await service.createCategory({ name: 'Marketing', type: 'ENTRADA' });
    await service.updateCategory(category.id, { active: false });

    await expect(service.createCategory({ name: ' marketing ', type: 'ENTRADA' })).rejects.toThrow(
      'Ja existe uma categoria com este nome.',
    );
  });

  it('allows the same normalized category name for entry and expense types', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(fake.prisma as never, {} as never, {} as never, {} as never);

    await expect(
      service.createCategory({ name: 'Marketing', type: 'ENTRADA' }),
    ).resolves.toMatchObject({
      name: 'Marketing',
      type: 'ENTRADA',
    });
    await expect(
      service.createCategory({ name: ' marketing ', type: 'SAIDA' }),
    ).resolves.toMatchObject({
      name: 'marketing',
      type: 'SAIDA',
    });
  });

  it('rejects normalized duplicate category names on update inside the same type', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(fake.prisma as never, {} as never, {} as never, {} as never);

    await service.createCategory({ name: 'Marketing', type: 'ENTRADA' });
    const commercial = await service.createCategory({ name: 'Comercial', type: 'ENTRADA' });

    await expect(service.updateCategory(commercial.id, { name: ' marketing ' })).rejects.toThrow(
      'Ja existe uma categoria com este nome.',
    );
  });

  it('allows updating a category with its own normalized name', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(fake.prisma as never, {} as never, {} as never, {} as never);

    const category = await service.createCategory({ name: 'Marketing', type: 'ENTRADA' });

    await expect(
      service.updateCategory(category.id, { name: ' Marketing ' }),
    ).resolves.toMatchObject({
      id: category.id,
      name: 'Marketing',
      type: 'ENTRADA',
    });
  });

  it('keeps enum validation for invalid financial category types', () => {
    const dto = plainToInstance(CreateFinancialCategoryDto, {
      name: 'Marketing',
      type: 'INVALIDO',
    });

    const errors = validateSync(dto);

    expect(errors.some((error) => error.property === 'type')).toBe(true);
  });

  it('summarizes all payment intents for a client without double counting grouped PIX', async () => {
    const clientA = '550e8400-e29b-41d4-a716-446655440000';
    const clientB = '550e8400-e29b-41d4-a716-446655440001';
    const prisma = createPaymentIntentsSummaryPrisma([
      { id: 'intent-a1-1', receivableClientId: clientA, status: 'WAITING_PAYMENT' },
      { id: 'intent-a1-2', receivableClientId: clientA, status: 'PAID' },
      { id: 'intent-a2-1', receivableClientId: clientA, status: 'CANCELED' },
      { id: 'intent-group-a', paymentGroupClientId: clientA, status: 'EXPIRED' },
      { id: 'intent-b1-1', receivableClientId: clientB, status: 'WAITING_PAYMENT' },
      { id: 'intent-b-group', paymentGroupClientId: clientB, status: 'PAID' },
    ]);
    const service = new FinanceService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.paymentIntentsSummary({ clientId: clientA })).resolves.toEqual({
      total: 4,
    });
    expect(prisma.paymentIntent.count).toHaveBeenCalledWith({
      where: {
        OR: [{ receivable: { clientId: clientA } }, { paymentGroup: { clientId: clientA } }],
      },
    });
  });

  it('summarizes receivables amounts by period without double counting overdue pending items', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T12:00:00.000Z'));
    const prisma = createReceivablesSummaryPrisma([
      {
        amount: new Prisma.Decimal('999.00'),
        client: { name: 'Bruno Agosto' },
        clientId: 'client-august',
        clientReference: { reference: 'AGO' },
        clientReferenceId: 'ref-august',
        description: 'Fora agosto',
        dueDate: parseBusinessDate('2026-08-31'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('100.00'),
        client: { name: 'Bruno Setembro' },
        clientId: 'client-bruno',
        clientReference: { reference: 'SET-001' },
        clientReferenceId: 'ref-bruno',
        description: 'Pendente futuro',
        dueDate: parseBusinessDate('2026-09-30'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('200.00'),
        client: { name: 'Bruno Setembro' },
        clientId: 'client-bruno',
        clientReference: { reference: 'SET-001' },
        clientReferenceId: 'ref-bruno',
        description: 'Pendente vencido',
        dueDate: parseBusinessDate('2026-09-01'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('300.00'),
        client: { name: 'Cliente Pago' },
        clientId: 'client-paid',
        clientReference: { reference: 'SET-002' },
        clientReferenceId: 'ref-paid',
        description: 'Recebido setembro',
        dueDate: parseBusinessDate('2026-09-15'),
        status: 'PAGO',
      },
      {
        amount: new Prisma.Decimal('400.00'),
        client: { name: 'Cliente Cancelado' },
        clientId: 'client-canceled',
        clientReference: { reference: 'SET-003' },
        clientReferenceId: 'ref-canceled',
        description: 'Cancelado setembro',
        dueDate: parseBusinessDate('2026-09-30'),
        status: 'CANCELADO',
      },
      {
        amount: new Prisma.Decimal('999.00'),
        client: { name: 'Bruno Outubro' },
        clientId: 'client-october',
        clientReference: { reference: 'OUT' },
        clientReferenceId: 'ref-october',
        description: 'Fora outubro',
        dueDate: parseBusinessDate('2026-10-01'),
        status: 'PAGO',
      },
    ]);
    const service = new FinanceService(prisma as never, {} as never, {} as never, {} as never);

    await expect(
      service.receivablesSummary({ startDate: '2026-09-01', endDate: '2026-09-30' }),
    ).resolves.toEqual({
      canceledAmount: '400.00',
      overdueAmount: '200.00',
      paidAmount: '300.00',
      pendingAmount: '100.00',
    });

    vi.useRealTimers();
  });

  it('classifies pending receivables by current business date across historical and future periods', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T12:00:00.000Z'));
    const prisma = createReceivablesSummaryPrisma([
      {
        amount: new Prisma.Decimal('80.00'),
        client: { name: 'Cliente Agosto' },
        clientId: 'client-august',
        clientReference: { reference: 'AGO-001' },
        clientReferenceId: 'ref-august',
        description: 'Pendente histórico',
        dueDate: parseBusinessDate('2026-08-15'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('50.00'),
        client: { name: 'Cliente Hoje' },
        clientId: 'client-today',
        clientReference: { reference: 'HOJE-001' },
        clientReferenceId: 'ref-today',
        description: 'Pendente hoje',
        dueDate: parseBusinessDate('2026-09-19'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('120.00'),
        client: { name: 'Cliente Outubro' },
        clientId: 'client-october',
        clientReference: { reference: 'OUT-001' },
        clientReferenceId: 'ref-october',
        description: 'Pendente futuro',
        dueDate: parseBusinessDate('2026-10-15'),
        status: 'PENDENTE',
      },
    ]);
    const service = new FinanceService(prisma as never, {} as never, {} as never, {} as never);

    await expect(
      service.receivablesSummary({ startDate: '2026-08-01', endDate: '2026-08-31' }),
    ).resolves.toMatchObject({ overdueAmount: '80.00', pendingAmount: '0.00' });
    await expect(
      service.receivablesSummary({ startDate: '2026-09-01', endDate: '2026-09-30' }),
    ).resolves.toMatchObject({ overdueAmount: '0.00', pendingAmount: '50.00' });
    await expect(
      service.receivablesSummary({ startDate: '2026-10-01', endDate: '2026-10-31' }),
    ).resolves.toMatchObject({ overdueAmount: '0.00', pendingAmount: '120.00' });

    vi.useRealTimers();
  });

  it('summarizes overdue status as only pending receivables before the Sao Paulo business date', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-01T15:00:00.000Z'));
    const prisma = createReceivablesSummaryPrisma([
      {
        amount: new Prisma.Decimal('100.00'),
        client: { name: 'Cliente Vencido' },
        clientId: 'client-overdue',
        clientReference: { reference: 'A' },
        clientReferenceId: 'ref-overdue',
        description: 'A - vencido operacional',
        dueDate: parseBusinessDate('2026-09-30'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('200.00'),
        client: { name: 'Cliente Hoje' },
        clientId: 'client-today',
        clientReference: { reference: 'B' },
        clientReferenceId: 'ref-today',
        description: 'B - pendente hoje',
        dueDate: parseBusinessDate('2026-10-01'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('300.00'),
        client: { name: 'Cliente Futuro' },
        clientId: 'client-future',
        clientReference: { reference: 'C' },
        clientReferenceId: 'ref-future',
        description: 'C - pendente futuro',
        dueDate: parseBusinessDate('2026-10-02'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('400.00'),
        client: { name: 'Cliente Pago' },
        clientId: 'client-paid',
        clientReference: { reference: 'D' },
        clientReferenceId: 'ref-paid',
        description: 'D - pago antigo',
        dueDate: parseBusinessDate('2026-09-30'),
        status: 'PAGO',
      },
      {
        amount: new Prisma.Decimal('500.00'),
        client: { name: 'Cliente Cancelado' },
        clientId: 'client-canceled',
        clientReference: { reference: 'E' },
        clientReferenceId: 'ref-canceled',
        description: 'E - cancelado antigo',
        dueDate: parseBusinessDate('2026-09-30'),
        status: 'CANCELADO',
      },
    ]);
    const service = new FinanceService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.receivablesSummary({ status: 'VENCIDO' })).resolves.toEqual({
      canceledAmount: '0.00',
      overdueAmount: '100.00',
      paidAmount: '0.00',
      pendingAmount: '0.00',
    });

    vi.useRealTimers();
  });

  it('keeps receivables summary independent from pagination and table status filters', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T12:00:00.000Z'));
    const prisma = createReceivablesSummaryPrisma([
      {
        amount: new Prisma.Decimal('100.00'),
        client: { name: 'Bruno Silva' },
        clientId: 'client-bruno',
        clientReference: { reference: 'BRU-001' },
        clientReferenceId: 'ref-bruno',
        description: 'Mensalidade Bruno',
        dueDate: parseBusinessDate('2026-09-30'),
        status: 'PENDENTE',
      },
      {
        amount: new Prisma.Decimal('250.00'),
        client: { name: 'Bruno Silva' },
        clientId: 'client-bruno',
        clientReference: { reference: 'BRU-001' },
        clientReferenceId: 'ref-bruno',
        description: 'Pago Bruno',
        dueDate: parseBusinessDate('2026-09-15'),
        status: 'PAGO',
      },
      {
        amount: new Prisma.Decimal('700.00'),
        client: { name: 'Soraia Lima' },
        clientId: 'client-soraia',
        clientReference: { reference: 'SOR-001' },
        clientReferenceId: 'ref-soraia',
        description: 'Pago Soraia',
        dueDate: parseBusinessDate('2026-09-15'),
        status: 'PAGO',
      },
    ]);
    const service = new FinanceService(prisma as never, {} as never, {} as never, {} as never);
    const baseQuery = {
      endDate: '2026-09-30',
      page: 1,
      pageSize: 10,
      search: 'Bruno',
      startDate: '2026-09-01',
    };

    const all = await service.receivablesSummary(baseQuery);
    const paidPageTwo = await service.receivablesSummary({
      ...baseQuery,
      page: 2,
      status: 'PAGO',
    });
    const canceledPageThree = await service.receivablesSummary({
      ...baseQuery,
      page: 3,
      status: 'CANCELADO',
    });

    expect(all).toEqual({
      canceledAmount: '0.00',
      overdueAmount: '0.00',
      paidAmount: '250.00',
      pendingAmount: '100.00',
    });
    expect(paidPageTwo).toEqual(all);
    expect(canceledPageThree).toEqual(all);

    vi.useRealTimers();
  });

  it('adds legacy imported entries to client paid totals without double counting operational payments', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-19T12:00:00.000Z'));
    const prisma = createReceivablesSummaryPrisma(
      [
        {
          amount: new Prisma.Decimal('100.00'),
          client: { name: 'Cliente Operacional' },
          clientId: 'client-1',
          clientReference: { reference: 'REF-1' },
          clientReferenceId: 'ref-1',
          description: 'Recebível pago',
          dueDate: parseBusinessDate('2026-09-10'),
          status: 'PAGO',
        },
      ],
      [
        {
          amount: new Prisma.Decimal('100.00'),
          client: { name: 'Cliente Operacional' },
          clientId: 'client-1',
          clientReference: { reference: 'REF-1' },
          clientReferenceId: 'ref-1',
          description: 'Recebimento operacional',
          notes: null,
          origin: 'RECEIVABLE_PAYMENT',
          transactionDate: parseBusinessDate('2026-09-10'),
          type: 'ENTRADA',
        },
        {
          amount: new Prisma.Decimal('35.00'),
          client: { name: 'Cliente Operacional' },
          clientId: 'client-1',
          clientReference: { reference: 'REF-1' },
          clientReferenceId: 'ref-1',
          description: 'Receita histórica',
          notes: 'PIX',
          origin: 'LEGACY_IMPORT',
          transactionDate: parseBusinessDate('2026-09-26'),
          type: 'ENTRADA',
        },
      ],
    );
    const service = new FinanceService(prisma as never, {} as never, {} as never, {} as never);

    await expect(service.receivablesSummary({ clientId: 'client-1' })).resolves.toMatchObject({
      paidAmount: '135.00',
    });

    vi.useRealTimers();
  });

  it('paginates receivables and legacy imports with global date ordering across page boundaries', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({ id: 'r-30', dueDate: parseBusinessDate('2026-09-30') }),
          receivableFixture({ id: 'r-20', dueDate: parseBusinessDate('2026-09-20') }),
          receivableFixture({ id: 'r-10', dueDate: parseBusinessDate('2026-09-10') }),
        ],
        [
          legacyTransactionFixture({
            id: 'l-25',
            transactionDate: parseBusinessDate('2026-09-25'),
          }),
          legacyTransactionFixture({
            id: 'l-15',
            transactionDate: parseBusinessDate('2026-09-15'),
          }),
          legacyTransactionFixture({
            id: 'l-05',
            transactionDate: parseBusinessDate('2026-09-05'),
          }),
        ],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(service.listReceivables({ page: 1, pageSize: 3 })).resolves.toMatchObject({
      items: [{ id: 'r-30' }, { id: 'legacy:l-25' }, { id: 'r-20' }],
      pagination: { page: 1, pageSize: 3, total: 6, totalPages: 2 },
    });
    await expect(service.listReceivables({ page: 2, pageSize: 3 })).resolves.toMatchObject({
      items: [{ id: 'legacy:l-15' }, { id: 'r-10' }, { id: 'legacy:l-05' }],
      pagination: { page: 2, pageSize: 3, total: 6, totalPages: 2 },
    });
  });

  it('prioritizes open client receivables before paid history and canceled records', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'paid-recent',
            dueDate: parseBusinessDate('2026-08-30'),
            paidAt: parseBusinessDate('2026-09-30'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'paid-older',
            dueDate: parseBusinessDate('2026-09-15'),
            paidAt: parseBusinessDate('2026-09-15'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'pending-future',
            dueDate: parseBusinessDate('2026-10-10'),
            paidAt: null,
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'pending-overdue',
            dueDate: parseBusinessDate('2026-09-01'),
            paidAt: null,
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'canceled-fallback',
            dueDate: parseBusinessDate('2026-09-20'),
            paidAt: null,
            status: 'CANCELADO',
          }),
        ],
        [
          legacyTransactionFixture({
            id: 'legacy-between-payments',
            transactionDate: parseBusinessDate('2026-09-20'),
          }),
        ],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ clientId: 'client-a', page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({
      items: [
        { id: 'pending-overdue', paidAt: null },
        { id: 'pending-future', paidAt: null },
        { id: 'paid-recent', paidAt: '2026-09-30' },
        { id: 'legacy:legacy-between-payments', paidAt: '2026-09-20' },
        { id: 'paid-older', paidAt: '2026-09-15' },
        { id: 'canceled-fallback', paidAt: null },
      ],
      pagination: { total: 6 },
    });
  });

  it('orders open client receivables by overdue, today and future due dates with deterministic ties', async () => {
    const sharedDueDate = parseBusinessDate('2026-10-01');
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'future-far',
            dueDate: parseBusinessDate('2026-10-20'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'today-later-created',
            createdAt: new Date('2026-09-02T12:00:00.000Z'),
            dueDate: sharedDueDate,
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'overdue',
            dueDate: parseBusinessDate('2026-09-30'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'future-near',
            dueDate: parseBusinessDate('2026-10-02'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'today-earlier-created',
            createdAt: new Date('2026-09-01T12:00:00.000Z'),
            dueDate: sharedDueDate,
            status: 'PENDENTE',
          }),
        ],
        [],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ clientId: 'client-a', page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({
      items: [
        { id: 'overdue' },
        { id: 'today-earlier-created' },
        { id: 'today-later-created' },
        { id: 'future-near' },
        { id: 'future-far' },
      ],
      pagination: { total: 5 },
    });
  });

  it('keeps paid client history ordered by paidAt and legacy transactionDate', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'paid-older',
            dueDate: parseBusinessDate('2026-08-01'),
            paidAt: parseBusinessDate('2026-09-12'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'paid-recent',
            dueDate: parseBusinessDate('2026-08-15'),
            paidAt: parseBusinessDate('2026-09-30'),
            status: 'PAGO',
          }),
        ],
        [
          legacyTransactionFixture({
            id: 'legacy-middle',
            transactionDate: parseBusinessDate('2026-09-20'),
          }),
        ],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ clientId: 'client-a', status: 'PAGO', page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({
      items: [{ id: 'paid-recent' }, { id: 'legacy:legacy-middle' }, { id: 'paid-older' }],
      pagination: { total: 3 },
    });
  });

  it('keeps canceled client receivables after open and paid groups with deterministic recent-date order', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'canceled-newer',
            dueDate: parseBusinessDate('2026-10-05'),
            status: 'CANCELADO',
          }),
          receivableFixture({
            id: 'paid-history',
            paidAt: parseBusinessDate('2026-09-15'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'open-reactivation',
            dueDate: parseBusinessDate('2026-10-01'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'canceled-older',
            dueDate: parseBusinessDate('2026-09-01'),
            status: 'CANCELADO',
          }),
        ],
        [],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ clientId: 'client-a', page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({
      items: [
        { id: 'open-reactivation' },
        { id: 'paid-history' },
        { id: 'canceled-newer' },
        { id: 'canceled-older' },
      ],
      pagination: { total: 4 },
    });
  });

  it('keeps client pagination after the prioritized open-paid-canceled ordering', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'paid-newer',
            paidAt: parseBusinessDate('2026-09-30'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'open-02',
            dueDate: parseBusinessDate('2026-10-02'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'canceled',
            dueDate: parseBusinessDate('2026-10-03'),
            status: 'CANCELADO',
          }),
          receivableFixture({
            id: 'open-01',
            dueDate: parseBusinessDate('2026-10-01'),
            status: 'PENDENTE',
          }),
        ],
        [
          legacyTransactionFixture({
            id: 'legacy-paid',
            transactionDate: parseBusinessDate('2026-09-20'),
          }),
        ],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ clientId: 'client-a', page: 1, pageSize: 2 }),
    ).resolves.toMatchObject({
      items: [{ id: 'open-01' }, { id: 'open-02' }],
      pagination: { page: 1, pageSize: 2, total: 5, totalPages: 3 },
    });
    await expect(
      service.listReceivables({ clientId: 'client-a', page: 2, pageSize: 2 }),
    ).resolves.toMatchObject({
      items: [{ id: 'paid-newer' }, { id: 'legacy:legacy-paid' }],
      pagination: { page: 2, pageSize: 2, total: 5, totalPages: 3 },
    });
  });

  it('places pending reactivation receivables in the open client group without special purpose handling', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'paid-history',
            paidAt: parseBusinessDate('2026-09-30'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'reactivation-pending',
            description: 'Reativacao - Plano Mensal',
            dueDate: parseBusinessDate('2026-10-01'),
            status: 'PENDENTE',
          }),
        ],
        [],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ clientId: 'client-a', page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({
      items: [
        { id: 'reactivation-pending', description: 'Reativacao - Plano Mensal' },
        { id: 'paid-history' },
      ],
      pagination: { total: 2 },
    });
  });

  it('keeps client status filters on their expected deterministic sort', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-01T14:00:00.000Z'));

    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'pending-future',
            dueDate: parseBusinessDate('2026-10-05'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'pending-today',
            dueDate: parseBusinessDate('2026-10-01'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'overdue-oldest',
            dueDate: parseBusinessDate('2026-09-20'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'overdue-newest',
            dueDate: parseBusinessDate('2026-09-30'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'paid-recent',
            paidAt: parseBusinessDate('2026-09-30'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'paid-older',
            paidAt: parseBusinessDate('2026-09-15'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'canceled-newer',
            dueDate: parseBusinessDate('2026-10-04'),
            status: 'CANCELADO',
          }),
          receivableFixture({
            id: 'canceled-older',
            dueDate: parseBusinessDate('2026-09-01'),
            status: 'CANCELADO',
          }),
        ],
        [],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ clientId: 'client-a', status: 'PENDENTE', page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({
      items: [
        { id: 'overdue-oldest' },
        { id: 'overdue-newest' },
        { id: 'pending-today' },
        { id: 'pending-future' },
      ],
      pagination: { total: 4 },
    });
    await expect(
      service.listReceivables({ clientId: 'client-a', status: 'VENCIDO', page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({
      items: [{ id: 'overdue-oldest' }, { id: 'overdue-newest' }],
      pagination: { total: 2 },
    });
    await expect(
      service.listReceivables({ clientId: 'client-a', status: 'PAGO', page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({
      items: [{ id: 'paid-recent' }, { id: 'paid-older' }],
      pagination: { total: 2 },
    });
    await expect(
      service.listReceivables({
        clientId: 'client-a',
        status: 'CANCELADO',
        page: 1,
        pageSize: 10,
      }),
    ).resolves.toMatchObject({
      items: [{ id: 'canceled-newer' }, { id: 'canceled-older' }],
      pagination: { total: 2 },
    });

    vi.useRealTimers();
  });

  it('keeps global receivable lists ordered by financial fallback date outside client history', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'paid-recent-old-due',
            dueDate: parseBusinessDate('2026-08-30'),
            paidAt: parseBusinessDate('2026-09-30'),
            status: 'PAGO',
          }),
          receivableFixture({
            id: 'pending-new-due',
            dueDate: parseBusinessDate('2026-10-10'),
            paidAt: null,
            status: 'PENDENTE',
          }),
        ],
        [],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(service.listReceivables({ page: 1, pageSize: 10 })).resolves.toMatchObject({
      items: [{ id: 'pending-new-due' }, { id: 'paid-recent-old-due' }],
      pagination: { total: 2 },
    });
  });

  it('orders operational pending receivables by nearest due date with deterministic ties', async () => {
    const sharedDueDate = parseBusinessDate('2026-10-01');
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'future-far',
            createdAt: new Date('2026-09-01T12:00:00.000Z'),
            dueDate: parseBusinessDate('2026-10-15'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'today-later-created',
            createdAt: new Date('2026-09-02T12:00:00.000Z'),
            dueDate: sharedDueDate,
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'today-earlier-created',
            createdAt: new Date('2026-09-01T12:00:00.000Z'),
            dueDate: sharedDueDate,
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'tomorrow',
            createdAt: new Date('2026-09-01T12:00:00.000Z'),
            dueDate: parseBusinessDate('2026-10-02'),
            status: 'PENDENTE',
          }),
        ],
        [],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ page: 1, pageSize: 10, sort: 'dueDateAsc', status: 'PENDENTE' }),
    ).resolves.toMatchObject({
      items: [
        { id: 'today-earlier-created' },
        { id: 'today-later-created' },
        { id: 'tomorrow' },
        { id: 'future-far' },
      ],
      pagination: { total: 4 },
    });
  });

  it('keeps due-date ascending pagination stable for operational receivables', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'day-03',
            dueDate: parseBusinessDate('2026-10-03'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'day-01',
            dueDate: parseBusinessDate('2026-10-01'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'day-02',
            dueDate: parseBusinessDate('2026-10-02'),
            status: 'PENDENTE',
          }),
        ],
        [],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({ page: 1, pageSize: 2, sort: 'dueDateAsc', status: 'PENDENTE' }),
    ).resolves.toMatchObject({
      items: [{ id: 'day-01' }, { id: 'day-02' }],
      pagination: { page: 1, pageSize: 2, total: 3, totalPages: 2 },
    });
    await expect(
      service.listReceivables({ page: 2, pageSize: 2, sort: 'dueDateAsc', status: 'PENDENTE' }),
    ).resolves.toMatchObject({
      items: [{ id: 'day-03' }],
      pagination: { page: 2, pageSize: 2, total: 3, totalPages: 2 },
    });
  });

  it('filters today receivables by exact due date with search and pending status', async () => {
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'today-match',
            client: { name: 'Cliente Hoje' },
            dueDate: parseBusinessDate('2026-10-01'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'tomorrow-match',
            client: { name: 'Cliente Hoje' },
            dueDate: parseBusinessDate('2026-10-02'),
            status: 'PENDENTE',
          }),
          receivableFixture({
            id: 'today-paid',
            client: { name: 'Cliente Hoje' },
            dueDate: parseBusinessDate('2026-10-01'),
            status: 'PAGO',
          }),
        ],
        [],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.listReceivables({
        dueDate: '2026-10-01',
        page: 1,
        pageSize: 10,
        search: 'Hoje',
        sort: 'dueDateAsc',
        status: 'PENDENTE',
      }),
    ).resolves.toMatchObject({
      items: [{ id: 'today-match' }],
      pagination: { total: 1 },
    });
  });

  it('keeps deterministic page placement when records share date and createdAt', async () => {
    const sharedDate = parseBusinessDate('2026-09-30');
    const sharedCreatedAt = new Date('2026-09-30T12:00:00.000Z');
    const service = new FinanceService(
      createListReceivablesPrisma(
        [
          receivableFixture({
            id: 'b-receivable',
            dueDate: sharedDate,
            createdAt: sharedCreatedAt,
          }),
          receivableFixture({
            id: 'd-receivable',
            dueDate: sharedDate,
            createdAt: sharedCreatedAt,
          }),
        ],
        [
          legacyTransactionFixture({
            id: 'a-legacy',
            transactionDate: sharedDate,
            createdAt: sharedCreatedAt,
          }),
          legacyTransactionFixture({
            id: 'c-legacy',
            transactionDate: sharedDate,
            createdAt: sharedCreatedAt,
          }),
        ],
      ) as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const firstRun = await service.listReceivables({ page: 1, pageSize: 2 });
    const secondRun = await service.listReceivables({ page: 2, pageSize: 2 });
    const repeatedFirstRun = await service.listReceivables({ page: 1, pageSize: 2 });

    expect(firstRun.items.map((item) => item.id)).toEqual(['legacy:a-legacy', 'b-receivable']);
    expect(secondRun.items.map((item) => item.id)).toEqual(['legacy:c-legacy', 'd-receivable']);
    expect(repeatedFirstRun.items.map((item) => item.id)).toEqual(
      firstRun.items.map((item) => item.id),
    );
  });

  it.each([
    { legacyCount: 120, name: 'large legacy history', receivableCount: 12 },
    { legacyCount: 12, name: 'reverse distribution', receivableCount: 120 },
    { legacyCount: 50, name: 'only legacy history', receivableCount: 0 },
    { legacyCount: 0, name: 'only receivables', receivableCount: 50 },
    { legacyCount: 0, name: 'empty client', receivableCount: 0 },
  ])('returns every unique item for $name', async ({ legacyCount, receivableCount }) => {
    const receivables = Array.from({ length: receivableCount }, (_, index) =>
      receivableFixture({
        id: `r-${String(index).padStart(3, '0')}`,
        dueDate: parseBusinessDate(`2026-09-${String((index % 28) + 1).padStart(2, '0')}`),
      }),
    );
    const legacyTransactions = Array.from({ length: legacyCount }, (_, index) =>
      legacyTransactionFixture({
        id: `l-${String(index).padStart(3, '0')}`,
        transactionDate: parseBusinessDate(`2026-09-${String((index % 28) + 1).padStart(2, '0')}`),
      }),
    );
    const service = new FinanceService(
      createListReceivablesPrisma(receivables, legacyTransactions) as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const pageSize = 10;
    const firstPage = await service.listReceivables({ page: 1, pageSize });
    const pages = await Promise.all(
      Array.from({ length: firstPage.pagination.totalPages }, (_, index) =>
        service.listReceivables({ page: index + 1, pageSize }),
      ),
    );
    const ids = pages.flatMap((page) => page.items.map((item) => item.id));

    expect(firstPage.pagination.total).toBe(receivableCount + legacyCount);
    expect(ids).toHaveLength(receivableCount + legacyCount);
    expect(new Set(ids).size).toBe(receivableCount + legacyCount);
  });

  it('keeps status, reference, client and transaction-origin filters scoped to the read model', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-20T12:00:00.000Z'));
    const prisma = createListReceivablesPrisma(
      [
        receivableFixture({ id: 'paid-a', status: 'PAGO', clientId: 'client-a' }),
        receivableFixture({
          id: 'pending-a',
          status: 'PENDENTE',
          dueDate: parseBusinessDate('2026-09-30'),
          clientId: 'client-a',
        }),
        receivableFixture({
          id: 'overdue-a',
          status: 'PENDENTE',
          dueDate: parseBusinessDate('2026-09-01'),
          clientId: 'client-a',
        }),
        receivableFixture({ id: 'canceled-a', status: 'CANCELADO', clientId: 'client-a' }),
        receivableFixture({ id: 'paid-b', status: 'PAGO', clientId: 'client-b' }),
      ],
      [
        legacyTransactionFixture({ id: 'legacy-a-ref-a', clientId: 'client-a' }),
        legacyTransactionFixture({
          id: 'legacy-a-ref-b',
          clientId: 'client-a',
          clientReferenceId: 'ref-b',
          clientReference: { reference: 'REF-B' },
        }),
        legacyTransactionFixture({ id: 'legacy-b', clientId: 'client-b' }),
        legacyTransactionFixture({ id: 'manual-a', clientId: 'client-a', origin: 'MANUAL' }),
        legacyTransactionFixture({
          id: 'receivable-payment-a',
          clientId: 'client-a',
          origin: 'RECEIVABLE_PAYMENT',
        }),
        legacyTransactionFixture({ id: 'legacy-expense-a', clientId: 'client-a', type: 'SAIDA' }),
      ],
    );
    const service = new FinanceService(prisma as never, {} as never, {} as never, {} as never);

    const paid = await service.listReceivables({
      clientId: 'client-a',
      status: 'PAGO',
      page: 1,
      pageSize: 20,
    });
    const pending = await service.listReceivables({
      clientId: 'client-a',
      status: 'PENDENTE',
      page: 1,
      pageSize: 20,
    });

    expect(paid.pagination.total).toBe(3);
    expect(paid.items.map((item) => item.id)).toEqual([
      'legacy:legacy-a-ref-a',
      'legacy:legacy-a-ref-b',
      'paid-a',
    ]);
    expect(pending.pagination.total).toBe(2);
    expect(pending.items.map((item) => item.id).sort()).toEqual(['overdue-a', 'pending-a']);
    await expect(
      service.listReceivables({ clientId: 'client-a', status: 'VENCIDO', page: 1, pageSize: 20 }),
    ).resolves.toMatchObject({
      items: [{ id: 'overdue-a' }],
      pagination: { total: 1 },
    });
    await expect(
      service.listReceivables({ clientId: 'client-a', status: 'CANCELADO', page: 1, pageSize: 20 }),
    ).resolves.toMatchObject({
      items: [{ id: 'canceled-a' }],
      pagination: { total: 1 },
    });
    await expect(
      service.listReceivables({
        clientId: 'client-a',
        clientReferenceId: 'ref-b',
        page: 1,
        pageSize: 20,
      }),
    ).resolves.toMatchObject({
      items: [{ id: 'legacy:legacy-a-ref-b' }],
      pagination: { total: 1 },
    });
    const clientB = await service.listReceivables({ clientId: 'client-b', page: 1, pageSize: 20 });

    expect(clientB.pagination.total).toBe(2);
    expect(clientB.items.map((item) => item.id).sort()).toEqual(['legacy:legacy-b', 'paid-b']);

    vi.useRealTimers();
  });

  it('models Edilson payment 11670 as legacy financial history without operational side effects', async () => {
    const legacyClient = {
      billingNoticeDays: 0,
      dueDate: '2026-10-26',
      id: '2352',
      name: 'edilson',
      recurringValue: '35.00',
      reference: 'edilson7581',
      status: 'ATIVO',
    };
    const legacyPayment = {
      client_id: 2352,
      data_criado: '2026-09-26',
      data_pagamento: '2026-09-26',
      id: 11670,
      observation: null,
      status: 'PAGO',
      tipo_pagamento: 'PIX',
      tipo_transacao: 'RECEITA',
      valor_debito: '35.00',
    };
    const crmClient = {
      billingNoticeDays: legacyClient.billingNoticeDays,
      dueDate: parseBusinessDate(legacyClient.dueDate),
      id: 'client-edilson',
      name: 'Edilson',
      recurringValue: new Prisma.Decimal(legacyClient.recurringValue),
      reference: 'edilson',
      status: 'ATIVO' as const,
    };
    const crmClientReference = {
      billingNoticeDays: legacyClient.billingNoticeDays,
      dueDate: parseBusinessDate(legacyClient.dueDate),
      id: 'reference-edilson-7581',
      recurringValue: new Prisma.Decimal(legacyClient.recurringValue),
      reference: legacyClient.reference,
      status: 'ATIVO' as const,
    };
    const category = {
      active: true,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Receita histórica',
      type: 'ENTRADA' as const,
      updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    };
    const legacyTransaction = {
      amount: new Prisma.Decimal('35.00'),
      category,
      categoryId: category.id,
      client: crmClient,
      clientId: crmClient.id,
      clientReference: crmClientReference,
      clientReferenceId: crmClientReference.id,
      createdAt: new Date('2026-09-27T10:00:00.000Z'),
      createdByUserId: null,
      description: `Receita histórica legado pagamento ${legacyPayment.id}`,
      id: 'transaction-payment-11670',
      notes: legacyPayment.observation,
      origin: 'LEGACY_IMPORT' as const,
      paymentGroupId: null,
      paymentMethod: legacyPayment.tipo_pagamento,
      receivable: null,
      receivableId: null,
      transactionDate: parseBusinessDate(legacyPayment.data_pagamento),
      type: 'ENTRADA' as const,
      updatedAt: new Date('2026-09-27T10:00:00.000Z'),
    };
    const paymentIntentCreate = vi.fn();
    const messageDispatchCreate = vi.fn();
    const clientEventCreate = vi.fn();
    const statusHistoryCreate = vi.fn();
    const recoveryCampaignCreate = vi.fn();
    const whatsAppConnectionCreate = vi.fn();
    const providerCreatePix = vi.fn();
    const matchesTransactionWhere = (where: Record<string, unknown>) => {
      if (where.type && legacyTransaction.type !== where.type) return false;
      if (where.origin && legacyTransaction.origin !== where.origin) return false;
      if (where.clientId && legacyTransaction.clientId !== where.clientId) return false;
      if (
        where.clientReferenceId &&
        legacyTransaction.clientReferenceId !== where.clientReferenceId
      ) {
        return false;
      }
      if (where.transactionDate) {
        const range = where.transactionDate as { gte?: Date; lte?: Date };
        if (range.gte && legacyTransaction.transactionDate < range.gte) return false;
        if (range.lte && legacyTransaction.transactionDate > range.lte) return false;
      }

      return true;
    };
    const prisma = {
      receivable: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('0.00') } }),
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
      financialTransaction: {
        aggregate: vi.fn(({ where }: { where: Record<string, unknown> }) =>
          Promise.resolve({
            _sum: {
              amount: matchesTransactionWhere(where)
                ? legacyTransaction.amount
                : new Prisma.Decimal('0.00'),
            },
          }),
        ),
        count: vi.fn(({ where }: { where: Record<string, unknown> }) =>
          Promise.resolve(matchesTransactionWhere(where) ? 1 : 0),
        ),
        findMany: vi.fn(({ where }: { where: Record<string, unknown> }) =>
          Promise.resolve(matchesTransactionWhere(where) ? [legacyTransaction] : []),
        ),
      },
      paymentIntent: { create: paymentIntentCreate },
      messageDispatch: { create: messageDispatchCreate },
      clientEvent: { create: clientEventCreate },
      clientStatusHistory: { create: statusHistoryCreate },
      recoveryCampaign: { create: recoveryCampaignCreate },
      whatsAppConnection: { create: whatsAppConnectionCreate },
      $transaction: <T>(items: Array<Promise<T>>) => Promise.all(items),
    };
    const service = new FinanceService(
      prisma as never,
      { createPix: providerCreatePix } as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.receivablesSummary({
        clientId: crmClient.id,
        clientReferenceId: crmClientReference.id,
        endDate: '2026-09-30',
        startDate: '2026-09-01',
      }),
    ).resolves.toEqual({
      canceledAmount: '0.00',
      overdueAmount: '0.00',
      paidAmount: '35.00',
      pendingAmount: '0.00',
    });
    await expect(
      service.listTransactions({
        clientId: crmClient.id,
        clientReferenceId: crmClientReference.id,
        endDate: '2026-09-30',
        origin: 'LEGACY_IMPORT',
        page: 1,
        pageSize: 10,
        startDate: '2026-09-01',
        type: 'ENTRADA',
      }),
    ).resolves.toMatchObject({
      items: [
        {
          amount: '35.00',
          category: { name: 'Receita histórica' },
          client: { name: 'Edilson' },
          clientReference: { reference: 'edilson7581' },
          id: 'transaction-payment-11670',
          origin: 'LEGACY_IMPORT',
          paymentMethod: 'PIX',
          receivableId: null,
          transactionDate: '2026-09-26',
          type: 'ENTRADA',
        },
      ],
      pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 },
    });
    await expect(
      service.listReceivables({
        clientId: crmClient.id,
        clientReferenceId: crmClientReference.id,
        endDate: '2026-09-30',
        page: 1,
        pageSize: 10,
        startDate: '2026-09-01',
      }),
    ).resolves.toMatchObject({
      items: [
        {
          amount: '35.00',
          client: { name: 'Edilson' },
          clientReference: { reference: 'edilson7581' },
          description: 'Pagamento / Receita histórica',
          displayStatus: 'PAGO',
          dueDate: '2026-09-26',
          id: 'legacy:transaction-payment-11670',
          origin: 'LEGACY_IMPORT',
          paymentIntents: [],
          paymentMethod: 'PIX',
          paymentTransactionId: 'transaction-payment-11670',
          sourceId: 'transaction-payment-11670',
          sourceKind: 'LEGACY_IMPORT',
          status: 'PAGO',
        },
      ],
      pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 },
    });
    await expect(
      service.listReceivables({
        clientId: crmClient.id,
        clientReferenceId: crmClientReference.id,
        endDate: '2026-09-30',
        page: 1,
        pageSize: 10,
        startDate: '2026-09-01',
        status: 'PENDENTE',
      }),
    ).resolves.toMatchObject({
      items: [],
      pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
    });
    expect(crmClient.recurringValue.toFixed(2)).toBe('35.00');
    expect(crmClientReference.recurringValue.toFixed(2)).toBe('35.00');
    expect(crmClientReference.dueDate).toEqual(parseBusinessDate('2026-10-26'));
    expect(crmClientReference.billingNoticeDays).toBe(0);
    expect(crmClientReference.status).toBe('ATIVO');
    expect(paymentIntentCreate).not.toHaveBeenCalled();
    expect(messageDispatchCreate).not.toHaveBeenCalled();
    expect(clientEventCreate).not.toHaveBeenCalled();
    expect(statusHistoryCreate).not.toHaveBeenCalled();
    expect(recoveryCampaignCreate).not.toHaveBeenCalled();
    expect(whatsAppConnectionCreate).not.toHaveBeenCalled();
    expect(providerCreatePix).not.toHaveBeenCalled();
  });

  it('pays three selected receivables from the same client as one manual payment group', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      fake.cycle as never,
      fake.recovery as never,
    );

    const group = await service.payReceivables(
      {
        receivableIds: fake.receivables.map((receivable) => receivable.id),
        paymentDate: '2026-09-20',
        categoryId: '11111111-1111-4111-8111-111111111111',
      },
      actorUserId,
    );

    expect(group).toMatchObject({ status: 'PAID', totalAmount: '120.00' });
    expect(fake.receivables.every((receivable) => receivable.status === 'PAGO')).toBe(true);
    expect(fake.transactions).toHaveLength(3);
    expect(fake.transactions.every((transaction) => transaction.paymentGroupId === group.id)).toBe(
      true,
    );
    expect(fake.cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(3);
    expect(fake.recovery.cancelActiveForReceivable).toHaveBeenCalledTimes(3);
    expect(fake.nextReceivables).toHaveLength(3);
    expect(fake.prisma.messageDispatch.updateMany).toHaveBeenCalledTimes(3);
    expect(fake.prisma.messageDispatch.updateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [
          { receivableId: fake.receivables[0]!.id },
          { items: { some: { receivableId: fake.receivables[0]!.id } } },
        ],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'RECEIVABLE_PAID',
        errorMessage: 'Cobranca futura cancelada porque a conta a receber foi paga.',
        nextAttemptAt: null,
      },
    });
  });

  it('allows paying one selected receivable and later another grouped selection', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      fake.cycle as never,
      fake.recovery as never,
    );

    await service.payReceivables(
      { receivableIds: [fake.receivables[0]!.id], paymentDate: '2026-09-20' },
      actorUserId,
    );
    await service.payReceivables(
      {
        receivableIds: [fake.receivables[1]!.id, fake.receivables[2]!.id],
        paymentDate: '2026-09-25',
      },
      actorUserId,
    );

    expect(fake.paymentGroups).toHaveLength(2);
    expect(fake.transactions).toHaveLength(3);
    expect(fake.receivables.every((receivable) => receivable.status === 'PAGO')).toBe(true);
  });

  it('rejects grouped payments with different clients or ineligible statuses', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    fake.receivables[2]!.clientId = fake.otherClient.id;

    await expect(
      service.payReceivables(
        {
          receivableIds: [fake.receivables[0]!.id, fake.receivables[2]!.id],
          paymentDate: '2026-09-20',
        },
        actorUserId,
      ),
    ).rejects.toThrow(ConflictException);

    fake.receivables[2]!.clientId = fake.client.id;
    fake.receivables[1]!.status = 'PAGO';

    await expect(
      service.payReceivables(
        {
          receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id],
          paymentDate: '2026-09-20',
        },
        actorUserId,
      ),
    ).rejects.toThrow(ConflictException);

    fake.receivables[1]!.status = 'CANCELADO';

    await expect(
      service.createReceivablesPix(
        { receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id] },
        actorUserId,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('advances each grouped renewal by its own due date and plan duration', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      fake.cycle as never,
      fake.recovery as never,
    );

    await service.payReceivables(
      {
        receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id],
        paymentDate: '2026-09-27',
      },
      actorUserId,
    );

    expect(fake.references[0]!.dueDate).toEqual(parseBusinessDate('2026-10-27'));
    expect(fake.references[0]!.billingAnchorDay).toBe(27);
    expect(fake.references[1]!.dueDate).toEqual(parseBusinessDate('2026-11-27'));
    expect(fake.references[1]!.billingAnchorDay).toBe(27);
  });

  it('creates one grouped PIX for the selected total and confirms it idempotently', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      fake.cycle as never,
      fake.recovery as never,
    );

    const intent = await service.createReceivablesPix(
      { receivableIds: fake.receivables.map((receivable) => receivable.id) },
      actorUserId,
    );
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-09-20T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({ amount: new Prisma.Decimal('120.00') }),
    );
    expect(fake.transactions).toHaveLength(3);
    expect(fake.prisma.$executeRawUnsafe).toHaveBeenCalledTimes(6);
    expect(fake.prisma.$executeRawUnsafe).toHaveBeenNthCalledWith(
      1,
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      `pix:receivable:${fake.receivables[0]!.id}`,
    );
    expect(fake.paymentIntents[0]!.status).toBe('PAID');
    expect(fake.paymentGroups[0]!.status).toBe('PAID');
    expect(fake.cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(3);
    expect(fake.recovery.cancelActiveForReceivable).toHaveBeenCalledTimes(3);
  });

  it('passes the selected provider when creating a new grouped PIX', async () => {
    const fake = createGroupedFinancePrisma();
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTPAY',
      providerTransactionId: 'fastpay-group-1',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('70.00'),
      pixCopyPaste: 'FASTPAY-GROUP-PIX',
      qrCodeData: null,
      expiresAt: new Date('2026-09-20T00:30:00.000Z'),
    } as never);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const intent = await service.createReceivablesPix(
      {
        receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id],
        provider: 'FASTPAY',
      },
      actorUserId,
    );

    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'FASTPAY', amount: new Prisma.Decimal('70.00') }),
    );
    expect(intent).toMatchObject({
      provider: 'FASTPAY',
      providerTransactionId: 'fastpay-group-1',
      pixCopyPaste: 'FASTPAY-GROUP-PIX',
    });
  });

  it('uses client preference when grouped PIX is created without an explicit provider', async () => {
    const fake = createGroupedFinancePrisma();
    fake.client.preferredPixProvider = 'FASTPAY';
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTPAY',
      providerTransactionId: 'fastpay-group-preferred',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('70.00'),
      pixCopyPaste: 'FASTPAY-GROUP-PREFERRED',
      qrCodeData: null,
      expiresAt: new Date('2026-09-20T00:30:00.000Z'),
    } as never);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );

    const intent = await service.createReceivablesPix(
      {
        receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id],
      },
      actorUserId,
    );

    expect(fake.credentials.ensureEligiblePixCreationProvider).toHaveBeenCalledWith('FASTPAY');
    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'FASTPAY', amount: new Prisma.Decimal('70.00') }),
    );
    expect(intent.provider).toBe('FASTPAY');
  });

  it('lets explicit grouped provider win over client preference', async () => {
    const fake = createGroupedFinancePrisma();
    fake.client.preferredPixProvider = 'FASTPAY';
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTFLOW',
      providerTransactionId: 'fastflow-group-explicit',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('70.00'),
      pixCopyPaste: 'FASTFLOW-GROUP-EXPLICIT',
      qrCodeData: null,
      expiresAt: new Date('2026-09-20T00:30:00.000Z'),
    } as never);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );

    const intent = await service.createReceivablesPix(
      {
        receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id],
        provider: 'FASTFLOW',
      },
      actorUserId,
    );

    expect(fake.credentials.ensureEligiblePixCreationProvider).not.toHaveBeenCalled();
    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'FASTFLOW' }),
    );
    expect(intent.provider).toBe('FASTFLOW');
  });

  it('persists the resolved fallback provider before grouped PIX creation', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await service.createReceivablesPix(
      { receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id] },
      actorUserId,
    );

    const input = fake.provider.createPix.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input).toHaveProperty('provider', 'MOCK');
  });

  it('persists a grouped PIX when the provider result has a normalized numeric transaction ID', async () => {
    const fake = createGroupedFinancePrisma();
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTFLOW',
      providerTransactionId: '75149',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('80.00'),
      pixCopyPaste: 'pix-copy-paste-grouped',
      qrCodeData: null,
      expiresAt: new Date('2026-09-20T00:30:00.000Z'),
    } as never);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const intent = await service.createReceivablesPix(
      { receivableIds: [fake.receivables[0]!.id, fake.receivables[2]!.id] },
      actorUserId,
    );

    expect(intent).toMatchObject({
      provider: 'FASTFLOW',
      providerTransactionId: '75149',
      status: 'WAITING_PAYMENT',
      amount: '80.00',
    });
    expect(fake.paymentIntents.at(0)).toMatchObject({
      paymentGroupId: fake.paymentGroups.at(0)!.id,
      providerTransactionId: '75149',
    });
    expect(typeof fake.paymentIntents.at(0)!.providerTransactionId).toBe('string');
  });

  it('serializes concurrent grouped PIX creation for the same receivables', async () => {
    const fake = createGroupedFinancePrisma({ rollbackOnError: false });
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];

    const results = await Promise.allSettled([
      service.createReceivablesPix({ receivableIds: ids }, actorUserId),
      service.createReceivablesPix({ receivableIds: [...ids].reverse() }, actorUserId),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.paymentGroups).toHaveLength(1);
    expect(fake.paymentIntents).toHaveLength(1);
  });

  it('creates one gated grouped PIX for a proven international client', async () => {
    const fake = createGroupedFinancePrisma();
    Object.assign(fake.client, {
      phone: '+351 912 345 678',
      phoneNormalized: '351912345678',
      phoneE164: '+351912345678',
    });
    fake.config.get.mockImplementation((key: string) =>
      key === 'PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED' ? 'true' : undefined,
    );
    const service = createFinanceService(fake as never);
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];

    await service.createReceivablesPix({ receivableIds: ids }, actorUserId, {
      allowInternationalManual: true,
    });

    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    const providerInput = fake.provider.createPix.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(providerInput).not.toHaveProperty('payerPhone');
    expect(providerInput.clientName).toBe(fake.client.name);
    expect(fake.paymentGroups).toHaveLength(1);
    expect(fake.paymentIntents).toHaveLength(1);
  });

  it('locks grouped receivables in sorted order', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const shuffled = [fake.receivables[2]!.id, fake.receivables[0]!.id, fake.receivables[1]!.id];

    await service.createReceivablesPix({ receivableIds: shuffled }, actorUserId);

    expect(fake.prisma.$executeRawUnsafe.mock.calls.map((call) => call[1])).toEqual([
      ...[...shuffled].sort().map((id) => `pix:receivable:${id}`),
      ...[...shuffled].sort(),
    ]);
  });

  it('serializes individual and grouped PIX creation for the same receivable', async () => {
    const fake = createGroupedFinancePrisma({ rollbackOnError: false });
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];

    const results = await Promise.allSettled([
      service.createReceivablePix(ids[0]!, actorUserId),
      service.createReceivablesPix({ receivableIds: ids }, actorUserId),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentGroups.length).toBeLessThanOrEqual(1);
  });

  it('returns active individual PIX conflict data without creating a grouped PIX', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];
    const activeIntent = await service.createReceivablePix(ids[0]!, actorUserId);

    let error: unknown;
    try {
      await service.createReceivablesPix({ receivableIds: ids }, actorUserId);
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'ACTIVE_PIX_CONFLICT',
      activePix: {
        type: 'INDIVIDUAL',
        matchesSelectedGroup: false,
        paymentIntent: {
          id: activeIntent.id,
          receivableId: ids[0],
          paymentGroupId: null,
          status: 'WAITING_PAYMENT',
        },
        receivable: {
          id: ids[0],
          reference: fake.references[0]!.reference,
          amount: '30.00',
        },
      },
    });
    expect(fake.paymentGroups).toHaveLength(0);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
  });

  it('returns matching grouped PIX conflict data without duplicating group or intent', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];
    const activeIntent = await service.createReceivablesPix({ receivableIds: ids }, actorUserId);

    let error: unknown;
    try {
      await service.createReceivablesPix({ receivableIds: [...ids].reverse() }, actorUserId);
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'ACTIVE_PIX_CONFLICT',
      activePix: {
        type: 'GROUPED',
        matchesSelectedGroup: true,
        paymentIntent: {
          id: activeIntent.id,
          paymentGroupId: fake.paymentGroups[0]!.id,
          status: 'WAITING_PAYMENT',
        },
        paymentGroup: {
          id: fake.paymentGroups[0]!.id,
          itemCount: 2,
          totalAmount: '70.00',
          items: [
            { id: ids[0], reference: fake.references[0]!.reference, amount: '30.00' },
            { id: ids[1], reference: fake.references[1]!.reference, amount: '40.00' },
          ],
        },
      },
    });
    expect(fake.paymentGroups).toHaveLength(1);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
  });

  it('replaces a matching active grouped PIX with the selected provider without duplicating the group', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];
    const previous = await service.createReceivablesPix({ receivableIds: ids }, actorUserId);
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTPAY',
      providerTransactionId: 'fastpay-group-replacement-1',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('70.00'),
      pixCopyPaste: 'FASTPAY-GROUP-REPLACEMENT',
      qrCodeData: null,
      expiresAt: new Date('2026-09-20T00:30:00.000Z'),
    } as never);

    const next = await service.replaceReceivablesPix(
      {
        receivableIds: [...ids].reverse(),
        provider: 'FASTPAY',
        expectedCurrentIntentId: previous.id,
        idempotencyKey: `grouped-pix-replace:${previous.id}:FASTPAY`,
      },
      actorUserId,
    );

    expect(fake.provider.createPix).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: 'FASTPAY',
        receivableId: fake.paymentGroups[0]!.id,
        amount: new Prisma.Decimal('70.00'),
      }),
    );
    expect(fake.paymentGroups).toHaveLength(1);
    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.paymentIntents[0]).toMatchObject({
      id: previous.id,
      paymentGroupId: fake.paymentGroups[0]!.id,
      status: 'SUPERSEDED',
    });
    expect(fake.paymentIntents[1]).toMatchObject({
      id: next.id,
      paymentGroupId: fake.paymentGroups[0]!.id,
      provider: 'FASTPAY',
      providerTransactionId: 'fastpay-group-replacement-1',
      status: 'WAITING_PAYMENT',
    });
    expect(fake.paymentGroups[0]).toMatchObject({ status: 'WAITING_PAYMENT' });
    const latestEvent = fake.events.at(-1) as { metadata?: unknown; type?: unknown } | undefined;
    expect(latestEvent).toMatchObject({ type: 'PIX_PAYMENT_INTENT_CREATED' });
    expect(latestEvent?.metadata).toMatchObject({
      paymentGroupId: fake.paymentGroups[0]!.id,
      receivableIds: [...ids].reverse(),
      previousPaymentIntentId: previous.id,
      previousProvider: previous.provider,
      paymentIntentId: next.id,
      provider: 'FASTPAY',
      replacement: true,
      groupedReplacement: true,
    });

    let conflict: unknown;
    try {
      await service.createReceivablesPix({ receivableIds: ids }, actorUserId);
    } catch (err) {
      conflict = err;
    }

    expect(conflict).toBeInstanceOf(ConflictException);
    expect((conflict as ConflictException).getResponse()).toMatchObject({
      activePix: {
        type: 'GROUPED',
        matchesSelectedGroup: true,
        paymentIntent: { id: next.id, provider: 'FASTPAY', status: 'WAITING_PAYMENT' },
      },
    });
    expect(fake.paymentGroups).toHaveLength(1);
    expect(fake.paymentIntents).toHaveLength(2);
  });

  it('keeps grouped replacement idempotent with the same key', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];
    const previous = await service.createReceivablesPix({ receivableIds: ids }, actorUserId);
    const idempotencyKey = `grouped-pix-replace:${previous.id}:FASTPAY`;
    fake.provider.createPix.mockResolvedValue({
      provider: 'FASTPAY',
      providerTransactionId: 'fastpay-group-replacement-idempotent',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('70.00'),
      pixCopyPaste: 'FASTPAY-GROUP-REPLACEMENT',
      qrCodeData: null,
      expiresAt: new Date('2026-09-20T00:30:00.000Z'),
    } as never);

    const first = await service.replaceReceivablesPix(
      {
        receivableIds: ids,
        provider: 'FASTPAY',
        expectedCurrentIntentId: previous.id,
        idempotencyKey,
      },
      actorUserId,
    );
    const second = await service.replaceReceivablesPix(
      {
        receivableIds: [...ids].reverse(),
        provider: 'FASTPAY',
        expectedCurrentIntentId: previous.id,
        idempotencyKey,
      },
      actorUserId,
    );

    expect(second.id).toBe(first.id);
    expect(fake.paymentGroups).toHaveLength(1);
    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(2);
  });

  it('blocks grouped replacement when the active conflict is an individual PIX', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];
    const individual = await service.createReceivablePix(ids[0]!, actorUserId);
    fake.provider.createPix.mockClear();

    await expect(
      service.replaceReceivablesPix(
        {
          receivableIds: ids,
          provider: 'FASTPAY',
          expectedCurrentIntentId: individual.id,
        },
        actorUserId,
      ),
    ).rejects.toThrow('PIX individual ativo');

    expect(fake.paymentGroups).toHaveLength(0);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it('blocks grouped replacement when an individual PIX is active even if a matching group exists', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const ids = [fake.receivables[0]!.id, fake.receivables[1]!.id];
    const grouped = await service.createReceivablesPix({ receivableIds: ids }, actorUserId);
    fake.paymentIntents.push({
      id: 'intent-individual-conflict',
      receivableId: ids[0],
      paymentGroupId: null,
      provider: 'FASTFLOW',
      providerTransactionId: 'individual-provider-conflict',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'INDIVIDUAL-CONFLICT',
      qrCodeData: null,
      expiresAt: new Date('2026-09-20T00:30:00.000Z'),
      paidAt: null,
      lastSyncAt: null,
      failureCode: null,
      failureMessage: null,
      createdAt: new Date('2026-09-20T00:00:01.000Z'),
      updatedAt: new Date('2026-09-20T00:00:01.000Z'),
    });
    fake.provider.createPix.mockClear();

    await expect(
      service.replaceReceivablesPix(
        {
          receivableIds: ids,
          provider: 'FASTPAY',
          expectedCurrentIntentId: grouped.id,
        },
        actorUserId,
      ),
    ).rejects.toThrow('PIX individual ativo');

    expect(fake.paymentIntents.find((intent) => intent.id === grouped.id)).toMatchObject({
      status: 'WAITING_PAYMENT',
    });
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it('keeps concurrent grouped paid sync to one effective write-off', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      fake.cycle as never,
    );
    const intent = await service.createReceivablesPix(
      { receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id] },
      actorUserId,
    );
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-09-20T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    const results = await Promise.allSettled([
      service.syncPaymentIntent(intent.id, actorUserId),
      service.syncPaymentIntent(intent.id, actorUserId),
    ]);

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    expect(fake.transactions).toHaveLength(2);
    expect(fake.cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(2);
    expect(fake.paymentGroups[0]!.status).toBe('PAID');
  });

  it('keeps grouped PIX receivables pending when provider expires the intent', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablesPix(
      { receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id] },
      actorUserId,
    );
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'expired',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'EXPIRED',
      paidAt: null,
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.receivables.every((receivable) => receivable.status === 'PENDENTE')).toBe(true);
    expect(fake.transactions).toHaveLength(0);
    expect(fake.paymentGroups[0]!.status).toBe('EXPIRED');
  });

  it.each(['CANCELED', 'FAILED'] as const)(
    'keeps grouped PIX receivables pending when provider returns %s',
    async (status) => {
      const fake = createGroupedFinancePrisma();
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
      );
      const intent = await service.createReceivablesPix(
        { receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id] },
        actorUserId,
      );
      fake.provider.getPixStatus.mockResolvedValue({
        provider: 'MOCK',
        providerTransactionId: intent.providerTransactionId,
        externalStatus: status.toLowerCase(),
        externalDepixId: null,
        blockchainTxId: null,
        status,
        paidAt: null,
        failureCode: status,
        failureMessage: null,
      });

      await service.syncPaymentIntent(intent.id, actorUserId);

      expect(fake.receivables.every((receivable) => receivable.status === 'PENDENTE')).toBe(true);
      expect(fake.transactions).toHaveLength(0);
      expect(fake.paymentGroups[0]!.status).toBe(status);
    },
  );

  it('rejects grouped PIX confirmation when an item was paid before provider confirmation', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      fake.cycle as never,
    );
    const intent = await service.createReceivablesPix(
      { receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id] },
      actorUserId,
    );
    fake.receivables[0]!.status = 'PAGO';
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-09-20T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await expect(service.syncPaymentIntent(intent.id, actorUserId)).rejects.toThrow(
      ConflictException,
    );
    expect(fake.transactions).toHaveLength(0);
    expect(fake.paymentIntents[0]!.status).toBe('WAITING_PAYMENT');
  });

  it('rejects grouped PIX confirmation when an item amount changed after creation', async () => {
    const fake = createGroupedFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      fake.cycle as never,
    );
    const intent = await service.createReceivablesPix(
      { receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id] },
      actorUserId,
    );
    fake.receivables[1]!.amount = new Prisma.Decimal('45.00');
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-09-20T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await expect(service.syncPaymentIntent(intent.id, actorUserId)).rejects.toThrow(
      ConflictException,
    );
    expect(fake.transactions).toHaveLength(0);
    expect(fake.paymentIntents[0]!.status).toBe('WAITING_PAYMENT');
  });

  it('rolls back the full manual group when one item fails', async () => {
    const fake = createGroupedFinancePrisma();
    fake.setFailTransactionAt(2);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      fake.cycle as never,
    );

    await expect(
      service.payReceivables(
        {
          receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id],
          paymentDate: '2026-09-20',
        },
        actorUserId,
      ),
    ).rejects.toThrow('forced grouped rollback');

    expect(fake.paymentGroups).toHaveLength(0);
    expect(fake.transactions).toHaveLength(0);
    expect(fake.receivables.every((receivable) => receivable.status === 'PENDENTE')).toBe(true);
  });

  it('pays a pending receivable once and registers the client timeline', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const transaction = await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-10-10', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-10-10'));
    expect(fake.transactions).toHaveLength(1);
    expect(transaction).toMatchObject({
      type: 'ENTRADA',
      origin: 'RECEIVABLE_PAYMENT',
      amount: '50.00',
      clientId: '44444444-4444-4444-8444-444444444444',
      receivableId: fake.receivable.id,
    });
    expect(
      fake.events.some(
        (event) =>
          event.type === 'PAYMENT_REGISTERED' &&
          typeof event.metadata === 'object' &&
          event.metadata !== null &&
          'receivableId' in event.metadata &&
          event.metadata.receivableId === fake.receivable.id,
      ),
    ).toBe(true);
    expect(fake.tx.messageDispatch.updateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [
          { receivableId: fake.receivable.id },
          { items: { some: { receivableId: fake.receivable.id } } },
        ],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'RECEIVABLE_PAID',
        errorMessage: 'Cobranca futura cancelada porque a conta a receber foi paga.',
        nextAttemptAt: null,
      },
    });

    await expect(
      service.payReceivable(
        fake.receivable.id,
        { paymentDate: '2026-10-10', categoryId: fake.entryCategory.id },
        actorUserId,
      ),
    ).rejects.toThrow('Apenas contas pendentes podem receber baixa.');
    expect(fake.transactions).toHaveLength(1);
  });

  it('activates a pending client from manual payment using the original due date cycle', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.status = 'PENDENTE_PAGAMENTO';
    fake.clientReference.dueDate = parseBusinessDate('2026-09-10');
    fake.clientReference.billingAnchorDay = 10;
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.dueDate = parseBusinessDate('2026-09-10');
    const { referral, referrals } = createReferralQualificationDouble();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-09-15', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.clientReference.status).toBe('ATIVO');
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-10'));
    expect(fake.transactions).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'STATUS_CHANGED')).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'CLIENT_STATUS_HISTORY')).toHaveLength(1);
    expect(referral.status).toBe('QUALIFIED');
    expect(referral.qualifiedAt).toBeInstanceOf(Date);
    expect(referrals.qualifyAfterInitialActivation).toHaveBeenCalledWith(
      fake.tx,
      fake.client.id,
      fake.clientReference.id,
      fake.receivable.id,
      actorUserId,
    );
  });

  it('ensures the next renewal receivable after initial activation payment', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.status = 'PENDENTE_PAGAMENTO';
    fake.clientReference.dueDate = parseBusinessDate('2026-09-10');
    fake.clientReference.billingAnchorDay = 10;
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.dueDate = parseBusinessDate('2026-09-10');
    const cycle = {
      ensureCurrentCycleReceivable: vi.fn().mockResolvedValue({ action: 'created' }),
    };
    const { referrals } = createReferralQualificationDouble();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-09-15', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.clientReference.status).toBe('ATIVO');
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-10'));
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledWith(
      fake.clientReference.id,
      fake.tx,
    );
  });

  it('activates the client after initial activation payment only when it was not active', async () => {
    const fake = createFinancePrisma();
    const siblingBefore = { ...fake.siblingReference };
    fake.client.status = 'INATIVO';
    fake.clientReference.status = 'PENDENTE_PAGAMENTO';
    fake.clientReference.dueDate = parseBusinessDate('2026-10-01');
    fake.clientReference.billingAnchorDay = 1;
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.dueDate = parseBusinessDate('2026-10-01');
    const cycle = {
      ensureCurrentCycleReceivable: vi.fn().mockResolvedValue({ action: 'created' }),
    };
    const { referrals } = createReferralQualificationDouble();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-10-01', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.client.status).toBe('ATIVO');
    expect(fake.clientReference.status).toBe('ATIVO');
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-11-01'));
    expect(fake.siblingReference).toMatchObject(siblingBefore);
    expect(fake.events.filter((event) => event.type === 'CLIENT_STATUS_HISTORY')).toHaveLength(2);
    expect(fake.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'CLIENT_STATUS_HISTORY',
          previousStatus: 'INATIVO',
          newStatus: 'ATIVO',
          reason: 'Cliente ativado apos pagamento inicial.',
        }),
      ]),
    );
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledWith(
      fake.clientReference.id,
      fake.tx,
    );
  });

  it('reactivates Valeria reference only after paid reactivation receivable', async () => {
    const fake = createFinancePrisma();
    fake.client.name = 'Valeria';
    fake.client.status = 'CANCELADO';
    fake.clientReference.reference = 'valeria6523';
    fake.clientReference.status = 'CANCELADO';
    fake.clientReference.planId = 'plan-anual';
    fake.clientReference.recurringValue = new Prisma.Decimal('0.00');
    fake.clientReference.dueDate = parseBusinessDate('2027-09-28');
    fake.clientReference.billingAnchorDay = 28;
    fake.receivable.purpose = 'REACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.description = 'Reativacao - Plano Mensal';
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.receivable.dueDate = parseBusinessDate('2026-09-30');
    fake.reactivation.planId = fake.plan.id;
    fake.reactivation.recurringValue = new Prisma.Decimal('30.00');
    fake.reactivation.activationDate = parseBusinessDate('2026-09-30');
    fake.reactivation.billingAnchorDay = 30;
    const cycle = {
      ensureCurrentCycleReceivable: vi.fn().mockResolvedValue({ action: 'created' }),
    };
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-09-30', categoryId: fake.activationCategory.id },
      actorUserId,
    );

    expect(fake.client.status).toBe('ATIVO');
    expect(fake.clientReference.status).toBe('ATIVO');
    expect(fake.clientReference.planId).toBe(fake.plan.id);
    expect(fake.clientReference.recurringValue).toEqual(new Prisma.Decimal('30.00'));
    expect(fake.clientReference.billingAnchorDay).toBe(30);
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-30'));
    expect(fake.reactivation.status).toBe('PAID');
    expect(fake.reactivation.paidAt).toEqual(parseBusinessDate('2026-09-30'));
    expect(fake.transactions).toHaveLength(1);
    expect(
      fake.events.filter((event) => event.type === 'CLIENT_REFERENCE_REACTIVATED'),
    ).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'CLIENT_STATUS_HISTORY')).toHaveLength(2);
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledWith(
      fake.clientReference.id,
      fake.tx,
    );
  });

  it('activates a pending reference after initial activation payment without referral', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.status = 'PENDENTE_PAGAMENTO';
    fake.clientReference.dueDate = parseBusinessDate('2026-09-10');
    fake.clientReference.billingAnchorDay = 10;
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.dueDate = parseBusinessDate('2026-09-10');
    const referrals = {
      qualifyAfterInitialActivation: vi.fn().mockResolvedValue(null),
    };
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-09-15', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.clientReference.status).toBe('ATIVO');
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-10'));
    expect(referrals.qualifyAfterInitialActivation).toHaveBeenCalledWith(
      fake.tx,
      fake.client.id,
      fake.clientReference.id,
      fake.receivable.id,
      actorUserId,
    );
  });

  it('qualifies referral for an already active reference after initial activation payment', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.status = 'ATIVO';
    fake.clientReference.dueDate = parseBusinessDate('2026-10-10');
    fake.clientReference.billingAnchorDay = 10;
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.dueDate = parseBusinessDate('2026-09-10');
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const { referral, referrals } = createReferralQualificationDouble();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-09-15', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.clientReference.status).toBe('ATIVO');
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-10'));
    expect(fake.clientReference.billingAnchorDay).toBe(10);
    expect(referral.status).toBe('QUALIFIED');
    expect(referral.qualifiedAt).toBeInstanceOf(Date);
    expect(cycle.ensureCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(nextReceivables).toHaveLength(0);
    expect(fake.events.filter((event) => event.type === 'STATUS_CHANGED')).toHaveLength(0);
    expect(fake.events.filter((event) => event.type === 'CLIENT_STATUS_HISTORY')).toHaveLength(0);
    expect(referrals.qualifyAfterInitialActivation).toHaveBeenCalledWith(
      fake.tx,
      fake.client.id,
      fake.clientReference.id,
      fake.receivable.id,
      actorUserId,
    );
  });

  it.each(['INATIVO' as const, 'CANCELADO' as const])(
    'does not qualify referral for %s reference after initial activation payment',
    async (status) => {
      const fake = createFinancePrisma();
      fake.clientReference.status = status;
      fake.clientReference.dueDate = parseBusinessDate('2026-10-10');
      fake.receivable.purpose = 'INITIAL_ACTIVATION';
      fake.receivable.renewalId = null;
      fake.receivable.dueDate = parseBusinessDate('2026-09-10');
      const { referral, referrals } = createReferralQualificationDouble();
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
        referrals as never,
      );

      await service.payReceivable(
        fake.receivable.id,
        { paymentDate: '2026-09-15', categoryId: fake.entryCategory.id },
        actorUserId,
      );

      expect(fake.clientReference.status).toBe(status);
      expect(referral.status).toBe('PENDING');
      expect(referrals.qualifyAfterInitialActivation).not.toHaveBeenCalled();
      expect(fake.events.filter((event) => event.type === 'STATUS_CHANGED')).toHaveLength(0);
    },
  );

  it('does not qualify referral after renewal payment', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.status = 'ATIVO';
    fake.receivable.purpose = 'RENEWAL';
    const { cycle } = createCycleRecorder(fake);
    const { referral, referrals } = createReferralQualificationDouble();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-10-10', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(referral.status).toBe('PENDING');
    expect(referrals.qualifyAfterInitialActivation).not.toHaveBeenCalled();
  });

  it.each(['QUALIFIED' as const, 'REWARDED' as const, 'CANCELED' as const])(
    'does not regress a %s referral after initial activation payment',
    async (status) => {
      const fake = createFinancePrisma();
      fake.clientReference.status = 'ATIVO';
      fake.receivable.purpose = 'INITIAL_ACTIVATION';
      fake.receivable.renewalId = null;
      const { referral, referrals } = createReferralQualificationDouble(status);
      const originalQualifiedAt = referral.qualifiedAt;
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
        referrals as never,
      );

      await service.payReceivable(
        fake.receivable.id,
        { paymentDate: '2026-10-10', categoryId: fake.entryCategory.id },
        actorUserId,
      );

      expect(referral.status).toBe(status);
      expect(referral.qualifiedAt).toBe(originalQualifiedAt);
      expect(referrals.qualifyAfterInitialActivation).toHaveBeenCalledWith(
        fake.tx,
        fake.client.id,
        fake.clientReference.id,
        fake.receivable.id,
        actorUserId,
      );
    },
  );

  it('advances the current reference cycle after manual renewal payment', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
    fake.clientReference.billingAnchorDay = 14;
    fake.receivable.dueDate = parseBusinessDate('2026-09-14');
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.clientReference.recurringValue = new Prisma.Decimal('30.00');
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-09-14', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-09-14'));
    expect(fake.transactions).toHaveLength(1);
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-14'));
    expect(fake.clientReference.billingAnchorDay).toBe(14);
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledWith(
      fake.clientReference.id,
      fake.tx,
    );
    expect(nextReceivables).toEqual([
      {
        clientReferenceId: fake.clientReference.id,
        purpose: 'RENEWAL',
        dueDate: parseBusinessDate('2026-10-14'),
        amount: new Prisma.Decimal('30.00'),
        status: 'PENDENTE',
      },
    ]);
    expect(
      fake.events.filter(
        (event) =>
          event.type === 'CLIENT_RENEWED' &&
          typeof event.metadata === 'object' &&
          event.metadata !== null &&
          'receivableId' in event.metadata &&
          event.metadata.receivableId === fake.receivable.id,
      ),
    ).toHaveLength(1);

    await expect(
      service.payReceivable(
        fake.receivable.id,
        { paymentDate: '2026-09-14', categoryId: fake.entryCategory.id },
        actorUserId,
      ),
    ).rejects.toThrow('Apenas contas pendentes podem receber baixa.');
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-14'));
    expect(fake.transactions).toHaveLength(1);
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
    expect(nextReceivables).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'CLIENT_RENEWED')).toHaveLength(1);
  });

  it('keeps the current anchor when a renewal is paid before due date', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
    fake.clientReference.billingAnchorDay = 14;
    fake.receivable.dueDate = parseBusinessDate('2026-09-14');
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-09-10', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-09-10'));
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-14'));
    expect(fake.clientReference.billingAnchorDay).toBe(14);
    expect(nextReceivables[0]).toMatchObject({
      dueDate: parseBusinessDate('2026-10-14'),
      status: 'PENDENTE',
    });
  });

  it.each([
    ['um dia atrasado', '2026-09-15', '2026-10-15', 15],
    ['varios dias atrasado', '2026-09-17', '2026-10-17', 17],
  ])(
    'moves the renewal anchor to payment date when manually paid %s',
    async (_case, paymentDate, expectedDueDate, expectedAnchor) => {
      const fake = createFinancePrisma();
      fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
      fake.clientReference.billingAnchorDay = 14;
      fake.receivable.dueDate = parseBusinessDate('2026-09-14');
      const { cycle, nextReceivables } = createCycleRecorder(fake);
      const recovery = { cancelActiveForReceivable: vi.fn().mockResolvedValue(undefined) };
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
        undefined,
        cycle as never,
        recovery as never,
      );

      await service.payReceivable(
        fake.receivable.id,
        { paymentDate, categoryId: fake.entryCategory.id },
        actorUserId,
      );

      expect(fake.receivable.dueDate).toEqual(parseBusinessDate('2026-09-14'));
      expect(fake.receivable.paidAt).toEqual(parseBusinessDate(paymentDate));
      expect(fake.clientReference.dueDate).toEqual(parseBusinessDate(expectedDueDate));
      expect(fake.clientReference.billingAnchorDay).toBe(expectedAnchor);
      expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
      expect(nextReceivables[0]).toMatchObject({
        clientReferenceId: fake.clientReference.id,
        purpose: 'RENEWAL',
        dueDate: parseBusinessDate(expectedDueDate),
        status: 'PENDENTE',
      });
      expect(recovery.cancelActiveForReceivable).toHaveBeenCalledWith(
        fake.tx,
        fake.receivable.id,
        'RECEIVABLE_PAID',
        'Conta a receber paga durante campanha de recuperacao.',
      );
    },
  );

  it.each([
    ['Mensal', 1, '2026-10-14'],
    ['Bimestral', 2, '2026-11-14'],
    ['Trimestral', 3, '2026-12-14'],
    ['Semestral', 6, '2027-03-14'],
    ['Anual', 12, '2027-09-14'],
  ])(
    'advances renewal payment using the real %s plan duration',
    async (_planName, durationMonths, expectedDueDate) => {
      const fake = createFinancePrisma();
      fake.plan.durationMonths = durationMonths;
      fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
      fake.clientReference.billingAnchorDay = 14;
      fake.receivable.dueDate = parseBusinessDate('2026-09-14');
      const { cycle, nextReceivables } = createCycleRecorder(fake);
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
        undefined,
        cycle as never,
      );

      await service.payReceivable(
        fake.receivable.id,
        { paymentDate: '2026-09-14', categoryId: fake.entryCategory.id },
        actorUserId,
      );

      expect(fake.clientReference.dueDate).toEqual(parseBusinessDate(expectedDueDate));
      expect(nextReceivables).toHaveLength(1);
      expect(nextReceivables[0]).toMatchObject({
        clientReferenceId: fake.clientReference.id,
        purpose: 'RENEWAL',
        dueDate: parseBusinessDate(expectedDueDate),
        status: 'PENDENTE',
      });
    },
  );

  it.each([
    ['Mensal', 1, '2026-10-17'],
    ['Bimestral', 2, '2026-11-17'],
    ['Trimestral', 3, '2026-12-17'],
    ['Semestral', 6, '2027-03-17'],
    ['Anual', 12, '2027-09-17'],
  ])(
    'uses the late payment date with the real %s plan duration',
    async (_planName, durationMonths, expectedDueDate) => {
      const fake = createFinancePrisma();
      fake.plan.durationMonths = durationMonths;
      fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
      fake.clientReference.billingAnchorDay = 14;
      fake.receivable.dueDate = parseBusinessDate('2026-09-14');
      const { cycle, nextReceivables } = createCycleRecorder(fake);
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
        undefined,
        cycle as never,
      );

      await service.payReceivable(
        fake.receivable.id,
        { paymentDate: '2026-09-17', categoryId: fake.entryCategory.id },
        actorUserId,
      );

      expect(fake.clientReference.dueDate).toEqual(parseBusinessDate(expectedDueDate));
      expect(fake.clientReference.billingAnchorDay).toBe(17);
      expect(nextReceivables[0]).toMatchObject({
        dueDate: parseBusinessDate(expectedDueDate),
        status: 'PENDENTE',
      });
    },
  );

  it('preserves billingAnchorDay 31 when renewal advances into February', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-01-31');
    fake.clientReference.billingAnchorDay = 31;
    fake.receivable.dueDate = parseBusinessDate('2026-01-31');
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-01-31', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-02-28'));
    expect(fake.clientReference.billingAnchorDay).toBe(31);
    expect(nextReceivables).toHaveLength(1);
    expect(nextReceivables[0]).toMatchObject({
      dueDate: parseBusinessDate('2026-02-28'),
      status: 'PENDENTE',
    });
  });

  it('resets anchor 31 to the real late payment day instead of February carryover', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-01-31');
    fake.clientReference.billingAnchorDay = 31;
    fake.receivable.dueDate = parseBusinessDate('2026-01-31');
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-02-03', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.receivable.dueDate).toEqual(parseBusinessDate('2026-01-31'));
    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-02-03'));
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-03-03'));
    expect(fake.clientReference.billingAnchorDay).toBe(3);
    expect(nextReceivables[0]).toMatchObject({
      dueDate: parseBusinessDate('2026-03-03'),
      status: 'PENDENTE',
    });
  });

  it('advances the current reference cycle after PIX renewal confirmation', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
    fake.clientReference.billingAnchorDay = 14;
    fake.receivable.dueDate = parseBusinessDate('2026-09-14');
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      status: 'PAID',
      paidAt: new Date('2026-09-14T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-14'));
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
    expect(nextReceivables).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'CLIENT_RENEWED')).toHaveLength(1);
  });

  it('advances PIX renewal from the late provider payment business date', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
    fake.clientReference.billingAnchorDay = 14;
    fake.receivable.dueDate = parseBusinessDate('2026-09-14');
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTPAY';
    fake.paymentIntents.at(0)!.providerTransactionId = 'fastpay-tx-1';
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'FASTPAY',
      providerTransactionId: 'fastpay-tx-1',
      status: 'PAID',
      paidAt: new Date('2026-09-17T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-09-17'));
    expect(fake.transactions).toHaveLength(1);
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-17'));
    expect(fake.clientReference.billingAnchorDay).toBe(17);
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
    expect(nextReceivables).toHaveLength(1);
  });

  it('uses Sao Paulo business date for PIX payment near UTC day boundary', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
    fake.clientReference.billingAnchorDay = 14;
    fake.receivable.dueDate = parseBusinessDate('2026-09-14');
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      status: 'PAID',
      paidAt: new Date('2026-09-15T01:30:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-09-14'));
    expect(fake.transactions[0]).toMatchObject({
      transactionDate: parseBusinessDate('2026-09-14'),
    });
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-14'));
    expect(fake.clientReference.billingAnchorDay).toBe(14);
    expect(nextReceivables[0]).toMatchObject({
      dueDate: parseBusinessDate('2026-10-14'),
      status: 'PENDENTE',
    });
  });

  it('does not advance unrelated references after a late renewal payment', async () => {
    const fake = createFinancePrisma();
    const secondReference = {
      ...fake.clientReference,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      reference: 'FIN-002',
      dueDate: parseBusinessDate('2026-09-20'),
      billingAnchorDay: 20,
    };
    fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
    fake.clientReference.billingAnchorDay = 14;
    fake.receivable.dueDate = parseBusinessDate('2026-09-14');
    (fake.tx.clientReference as { update: unknown }).update = ({
      where,
      data,
    }: {
      where: { id: string };
      data: object;
    }) => {
      const target = where.id === fake.clientReference.id ? fake.clientReference : secondReference;
      Object.assign(target, data);
      return Promise.resolve(target);
    };
    const { cycle } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-09-17', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-17'));
    expect(secondReference.dueDate).toEqual(parseBusinessDate('2026-09-20'));
    expect(secondReference.billingAnchorDay).toBe(20);
  });

  it('does not advance another reference when receivable relation is inconsistent', async () => {
    const fake = createFinancePrisma();
    fake.receivable.clientReferenceId = '88888888-8888-4888-8888-888888888888';
    const originalDueDate = fake.clientReference.dueDate;
    const { cycle } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-10-10', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    expect(fake.clientReference.dueDate).toEqual(originalDueDate);
    expect(cycle.ensureCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(fake.events.filter((event) => event.type === 'CLIENT_RENEWED')).toHaveLength(0);
  });

  it.each([
    ['INITIAL_ACTIVATION' as const, 'PENDENTE' as const],
    ['RENEWAL' as const, 'CANCELADO' as const],
    ['RENEWAL' as const, 'PAGO' as const],
  ])('does not advance cycle for %s receivable with %s status', async (purpose, status) => {
    const fake = createFinancePrisma();
    fake.receivable.purpose = purpose;
    fake.receivable.status = status;
    const originalDueDate = fake.clientReference.dueDate;
    const { cycle } = createCycleRecorder(fake);
    const { referrals } = createReferralQualificationDouble();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
      cycle as never,
    );

    const payment = service.payReceivable(
      fake.receivable.id,
      { paymentDate: '2026-10-10', categoryId: fake.entryCategory.id },
      actorUserId,
    );

    if (status === 'PENDENTE') {
      await payment;
    } else {
      await expect(payment).rejects.toThrow('Apenas contas pendentes podem receber baixa.');
    }

    expect(fake.clientReference.dueDate).toEqual(originalDueDate);
    expect(cycle.ensureCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(fake.events.filter((event) => event.type === 'CLIENT_RENEWED')).toHaveLength(0);
  });

  it('cancels only pending receivables with a reason and no financial transaction', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await service.cancelReceivable(
      fake.receivable.id,
      { reason: 'Cobrança criada incorretamente.' },
      actorUserId,
    );

    expect(fake.receivable.status).toBe('CANCELADO');
    expect(fake.receivable.cancelReason).toBe('Cobrança criada incorretamente.');
    expect(fake.receivable.canceledAt).toBeInstanceOf(Date);
    expect(fake.transactions).toHaveLength(0);
    expect(
      fake.events.some(
        (event) =>
          event.type === 'RECEIVABLE_CANCELED' &&
          typeof event.metadata === 'object' &&
          event.metadata !== null &&
          'receivableId' in event.metadata &&
          event.metadata.receivableId === fake.receivable.id,
      ),
    ).toBe(true);
    expect(fake.tx.messageDispatch.updateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [
          { receivableId: fake.receivable.id },
          { items: { some: { receivableId: fake.receivable.id } } },
        ],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'RECEIVABLE_CANCELED',
        errorMessage: 'Cobranca futura cancelada porque a conta a receber foi cancelada.',
        nextAttemptAt: null,
      },
    });
  });

  it('rejects an expense using an entry category', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.createManualExpense(
        {
          description: 'Servidor VPS',
          amount: 80,
          categoryId: fake.entryCategory.id,
          transactionDate: '2026-10-10',
        },
        actorUserId,
      ),
    ).rejects.toThrow('Categoria incompativel com o tipo da movimentacao.');
  });

  it('generates a mock PIX for a pending receivable', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);

    expect(intent).toMatchObject({
      receivableId: fake.receivable.id,
      provider: 'MOCK',
      status: 'WAITING_PAYMENT',
      amount: '50.00',
      expiresAt: '2026-10-10T00:30:00.000Z',
    });
    expect(intent.pixCopyPaste).toContain('MOCK-PIX');
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.tx.$executeRawUnsafe).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      `pix:receivable:${fake.receivable.id}`,
    );
  });

  it('forwards client email and durable intent identifiers to Mercado Pago', async () => {
    const fake = createFinancePrisma();
    Object.assign(fake.client, { email: 'cliente@example.com' });
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'MERCADO_PAGO',
      providerEnvironment: 'TEST',
      providerTransactionId: 'mp-order-1',
      externalReference: 'intent-1',
      externalStatus: 'action_required/waiting_transfer',
      externalDepixId: 'mp-payment-1',
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('50.00'),
      pixCopyPaste: 'mp-pix-copy',
      qrCodeData: 'mp-qr-code',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    });
    const service = createFinanceService(fake);

    await service.createReceivablePix(fake.receivable.id, actorUserId, {
      provider: 'MERCADO_PAGO',
    });

    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'MERCADO_PAGO',
        payerEmail: 'cliente@example.com',
        idempotencyKey: 'intent-1',
        externalReference: 'intent-1',
      }),
    );
    expect(fake.paymentIntents.at(0)).toMatchObject({
      provider: 'MERCADO_PAGO',
      providerEnvironment: 'TEST',
      providerTransactionId: 'mp-order-1',
      providerExternalReference: 'intent-1',
      externalDepixId: 'mp-payment-1',
    });
  });

  it('uses a validated transient payer email without changing the client record', async () => {
    const fake = createFinancePrisma();
    Object.assign(fake.client, { email: null });
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'MERCADO_PAGO',
      providerEnvironment: 'TEST',
      providerTransactionId: 'mp-order-transient-email',
      externalReference: 'intent-1',
      externalStatus: 'action_required/waiting_transfer',
      externalDepixId: 'mp-payment-transient-email',
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('50.00'),
      pixCopyPaste: 'mp-pix-copy',
      qrCodeData: 'mp-qr-code',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    });
    const service = createFinanceService(fake);

    await service.createReceivablePix(fake.receivable.id, actorUserId, {
      provider: 'MERCADO_PAGO',
      payerEmail: 'transitorio@example.com',
    });

    expect(fake.credentials.ensureEligiblePixCreationProvider).toHaveBeenCalledWith('MERCADO_PAGO');
    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({ payerEmail: 'transitorio@example.com' }),
    );
    expect(fake.client.email).toBeNull();
  });

  it('rejects explicit Mercado Pago before reserving an intent when the environment is blocked', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    fake.credentials.ensureEligiblePixCreationProvider.mockRejectedValueOnce(
      new BadRequestException(
        'Mercado Pago PRODUCTION permanece bloqueado ate homologacao separada.',
      ),
    );

    await expect(
      service.createReceivablePix(fake.receivable.id, actorUserId, {
        provider: 'MERCADO_PAGO',
        payerEmail: 'transitorio@example.com',
      }),
    ).rejects.toThrow('PRODUCTION permanece bloqueado');

    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.paymentIntents).toHaveLength(0);
  });

  it('blocks grouped Mercado Pago creation until GROUP1 without touching the provider', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    await expect(
      service.createReceivablesPix(
        { receivableIds: [fake.receivable.id], provider: 'MERCADO_PAGO' },
        actorUserId,
      ),
    ).rejects.toThrow(
      'Pix agrupado Mercado Pago sera habilitado somente na fase MERCADOPAGO-PIX-GROUP1.',
    );
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it('blocks grouped Mercado Pago selected from the client preference', async () => {
    const fake = createGroupedFinancePrisma();
    fake.client.preferredPixProvider = 'MERCADO_PAGO';
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );

    await expect(
      service.createReceivablesPix(
        { receivableIds: [fake.receivables[0]!.id, fake.receivables[1]!.id] },
        actorUserId,
      ),
    ).rejects.toThrow(
      'Pix agrupado Mercado Pago sera habilitado somente na fase MERCADOPAGO-PIX-GROUP1.',
    );
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it.each(['FASTFLOW', 'FASTPAY', 'FASTPIX'] as const)(
    'uses client preferred provider %s for individual PIX without explicit provider',
    async (preferredProvider) => {
      const fake = createFinancePrisma();
      fake.client.preferredPixProvider = preferredProvider;
      const service = createFinanceService(fake);

      const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);

      expect(fake.credentials.ensureEligiblePixCreationProvider).toHaveBeenCalledWith(
        preferredProvider,
      );
      expect(fake.provider.createPix).toHaveBeenCalledWith(
        expect.objectContaining({ provider: preferredProvider }),
      );
      expect(intent.provider).toBe(preferredProvider);
    },
  );

  it.each([
    ['FASTPAY' as const, 'FASTFLOW' as const],
    ['FASTFLOW' as const, 'FASTPAY' as const],
  ])('lets explicit provider %s win over client preference %s', async (explicit, preferred) => {
    const fake = createFinancePrisma();
    fake.client.preferredPixProvider = preferred;
    const service = createFinanceService(fake);

    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId, {
      provider: explicit,
    });

    expect(fake.credentials.ensureEligiblePixCreationProvider).not.toHaveBeenCalled();
    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({ provider: explicit }),
    );
    expect(intent.provider).toBe(explicit);
  });

  it('returns a clear error when the preferred provider is unavailable', async () => {
    const fake = createFinancePrisma();
    fake.client.preferredPixProvider = 'FASTPAY';
    fake.credentials.ensureEligiblePixCreationProvider.mockRejectedValueOnce(
      new NotFoundException('Credencial de pagamento nao configurada.'),
    );
    const service = createFinanceService(fake);

    await expect(service.createReceivablePix(fake.receivable.id, actorUserId)).rejects.toThrow(
      'Provider PIX preferido do cliente indisponivel ou nao configurado: FastPay.',
    );

    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.paymentIntents).toHaveLength(0);
  });

  it.each(['RENEWAL', 'INITIAL_ACTIVATION', 'REACTIVATION'] as const)(
    'uses client preference for %s receivable PIX',
    async (purpose) => {
      const fake = createFinancePrisma();
      fake.client.preferredPixProvider = 'FASTPIX';
      fake.receivable.purpose = purpose;
      if (purpose !== 'RENEWAL') fake.receivable.renewalId = null;
      const service = createFinanceService(fake);

      const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);

      expect(intent.provider).toBe('FASTPIX');
      expect(fake.provider.createPix).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'FASTPIX' }),
      );
    },
  );

  it('keeps existing PaymentIntent provider when client preference changes later', async () => {
    const fake = createFinancePrisma();
    fake.client.preferredPixProvider = 'FASTPAY';
    const service = createFinanceService(fake);

    const first = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents[0]!.status = 'EXPIRED';
    fake.client.preferredPixProvider = 'FASTFLOW';
    const second = await service.createReceivablePix(fake.receivable.id, actorUserId);

    expect(first.provider).toBe('FASTPAY');
    expect(second.provider).toBe('FASTFLOW');
    expect(fake.paymentIntents.map((intent) => intent.provider)).toEqual(['FASTPAY', 'FASTFLOW']);
  });

  it('persists an individual PIX when the provider returns a string transaction ID', async () => {
    const fake = createFinancePrisma();
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: 'qr-code-data',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    } as never);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);

    expect(intent).toMatchObject({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      status: 'WAITING_PAYMENT',
      amount: '30.00',
    });
    expect(fake.paymentIntents.at(0)).toMatchObject({
      providerTransactionId: '75148',
      status: 'WAITING_PAYMENT',
    });
  });

  it('keeps the durable reservation when final persistence fails after provider success', async () => {
    const fake = createFinancePrisma();
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: 'qr-code-data',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    } as never);
    const originalUpdateMany = fake.tx.paymentIntent.updateMany;
    fake.tx.paymentIntent.updateMany = vi.fn(
      (args: {
        where: {
          id?: string | { not: string };
          receivableId?: string;
          status?: { in?: string[]; not?: string };
        };
        data: Record<string, unknown>;
      }) => {
        if ('providerTransactionId' in args.data) {
          throw new Prisma.PrismaClientValidationError(
            'Argument providerTransactionId: Expected String or Null, provided Int.',
            { clientVersion: 'test' },
          );
        }
        return originalUpdateMany(args);
      },
    );
    fake.prisma.paymentIntent.updateMany = fake.tx.paymentIntent.updateMany;
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(service.createReceivablePix(fake.receivable.id, actorUserId)).rejects.toThrow(
      'Expected String or Null',
    );

    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]).toMatchObject({ status: 'CREATED' });
    expect(fake.transactions).toHaveLength(0);
    expect(fake.events).toHaveLength(0);
    expect(fake.receivable.status).toBe('PENDENTE');
  });

  it('preserves local state when provider rejects PIX creation credentials', async () => {
    const fake = createFinancePrisma();
    fake.provider.createPix.mockRejectedValueOnce(
      new BadGatewayException('Credencial do provider invalida ou nao autorizada.'),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(service.createReceivablePix(fake.receivable.id, actorUserId)).rejects.toThrow(
      BadGatewayException,
    );

    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]).toMatchObject({ status: 'CREATED' });
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('does not silently create another active PIX for the same receivable', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const first = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const second = await service.createReceivablePix(fake.receivable.id, actorUserId);

    expect(second.id).toBe(first.id);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent PIX creation for the same receivable', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const [first, second] = await Promise.all([
      service.createReceivablePix(fake.receivable.id, actorUserId),
      service.createReceivablePix(fake.receivable.id, actorUserId),
    ]);

    expect(second.id).toBe(first.id);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
  });

  it('keeps expired PIX history and allows a new PIX', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const expired = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.status = 'EXPIRED';
    const renewed = await service.createReceivablePix(fake.receivable.id, actorUserId);

    expect(expired.id).not.toBe(renewed.id);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.paymentIntents.map((intent) => intent.status)).toEqual([
      'EXPIRED',
      'WAITING_PAYMENT',
    ]);
  });

  it('previews PIX replacement without provider calls or writes', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const current = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockClear();

    const preview = await service.previewReceivablePixReplacement(fake.receivable.id, {
      provider: current.provider,
    });

    expect(preview).toMatchObject({
      replaceable: true,
      provider: current.provider,
      currentIntent: { id: current.id, status: 'WAITING_PAYMENT' },
      blockers: [],
    });
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
  });

  it('creates a new PIX attempt and marks the previous local intent as superseded', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const previousStored = { ...fake.paymentIntents[0] };
    fake.provider.createPix.mockClear();

    const next = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: previous.provider,
        expectedCurrentIntentId: previous.id,
        reason: 'QR expirado',
        idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}`,
      },
      actorUserId,
    );

    expect(next.id).not.toBe(previous.id);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.paymentIntents[0]).toMatchObject({
      id: previousStored.id,
      status: 'SUPERSEDED',
      providerTransactionId: previousStored.providerTransactionId,
      pixCopyPaste: previousStored.pixCopyPaste,
      qrCodeData: previousStored.qrCodeData,
      externalStatus: previousStored.externalStatus,
      amount: previousStored.amount,
    });
    expect(fake.paymentIntents[1]).toMatchObject({
      receivableId: fake.receivable.id,
      provider: previous.provider,
      status: 'WAITING_PAYMENT',
      amount: fake.receivable.amount,
    });
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.receivable.paidAt).toBeNull();
    expect(fake.transactions).toHaveLength(0);
  });

  it('creates a replacement with the corrected receivable amount and a new PIX identity', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const previousCopyPaste = previous.pixCopyPaste;
    fake.receivable.amount = new Prisma.Decimal('75.00');
    fake.provider.createPix.mockClear();
    fake.provider.createPix.mockResolvedValueOnce({
      provider: previous.provider,
      providerTransactionId: 'corrected-amount-transaction',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('75.00'),
      pixCopyPaste: 'corrected-amount-copy-paste',
      qrCodeData: 'corrected-amount-qr-code',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    });

    const replacement = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: previous.provider,
        expectedCurrentIntentId: previous.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}:75.00`,
      },
      actorUserId,
    );

    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({ amount: new Prisma.Decimal('75.00') }),
    );
    expect(replacement).toMatchObject({
      providerTransactionId: 'corrected-amount-transaction',
      amount: '75.00',
      pixCopyPaste: 'corrected-amount-copy-paste',
    });
    expect(replacement.id).not.toBe(previous.id);
    expect(replacement.pixCopyPaste).not.toBe(previousCopyPaste);
    expect(fake.paymentIntents.map((intent) => intent.status)).toEqual([
      'SUPERSEDED',
      'WAITING_PAYMENT',
    ]);
    expect(fake.transactions).toHaveLength(0);
  });

  it('replaces a gated international PIX without changing its canonical payer', async () => {
    const fake = createFinancePrisma();
    Object.assign(fake.client, {
      phone: '+1 (407) 639-0665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
    fake.config.get.mockImplementation((key: string) =>
      key === 'PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED' ? 'true' : undefined,
    );
    const service = createFinanceService(fake);
    const authorization = { allowInternationalManual: true };
    const previous = await service.createReceivablePix(
      fake.receivable.id,
      actorUserId,
      {},
      authorization,
    );
    fake.provider.createPix.mockClear();

    const next = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: previous.provider,
        expectedCurrentIntentId: previous.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}`,
      },
      actorUserId,
      authorization,
    );

    expect(next.id).not.toBe(previous.id);
    expect(fake.provider.createPix.mock.calls[0]?.[0]).not.toHaveProperty('payerPhone');
    expect(fake.paymentIntents.map((intent) => intent.status)).toEqual([
      'SUPERSEDED',
      'WAITING_PAYMENT',
    ]);
  });

  it('allows manual FastPIX replacement without creating another receivable', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    Object.assign(fake.paymentIntents[0]!, {
      provider: 'FASTFLOW',
      providerTransactionId: 'fastflow-old-1',
    });
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-new-1',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: fake.receivable.amount,
      pixCopyPaste: 'fastpix-copy-paste',
      qrCodeData: 'fastpix-qr-code',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    });

    const preview = await service.previewReceivablePixReplacement(fake.receivable.id, {
      provider: 'FASTPIX',
    });
    const next = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: 'FASTPIX',
        expectedCurrentIntentId: previous.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}:FASTPIX`,
      },
      actorUserId,
    );

    expect(preview).toMatchObject({
      replaceable: true,
      provider: 'FASTPIX',
      currentIntent: { id: previous.id, provider: 'FASTFLOW' },
    });
    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'FASTPIX', receivableId: fake.receivable.id }),
    );
    expect(next).toMatchObject({
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-new-1',
      status: 'WAITING_PAYMENT',
    });
    expect(fake.receivable.id).toBe('77777777-7777-4777-8777-777777777777');
    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.paymentIntents[0]).toMatchObject({
      id: previous.id,
      provider: 'FASTFLOW',
      providerTransactionId: 'fastflow-old-1',
      status: 'SUPERSEDED',
    });
    expect(fake.paymentIntents[1]).toMatchObject({
      receivableId: fake.receivable.id,
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-new-1',
      status: 'WAITING_PAYMENT',
    });
    expect(fake.transactions).toHaveLength(0);
  });

  it('settles a superseded old PIX when the provider later reports it paid', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: oldIntent.provider,
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${oldIntent.id}`,
      },
      actorUserId,
    );
    fake.provider.getPixStatus.mockResolvedValue({
      provider: oldIntent.provider,
      providerTransactionId: oldIntent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-10-10T12:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(oldIntent.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({ id: oldIntent.id, status: 'PAID' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('does not create a second financial transaction when both replaced PIX attempts are paid', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const newIntent = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: oldIntent.provider,
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${oldIntent.id}`,
      },
      actorUserId,
    );

    fake.provider.getPixStatus.mockImplementation((providerTransactionId: string) =>
      Promise.resolve({
        provider: oldIntent.provider,
        providerTransactionId,
        externalStatus: 'paid',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'PAID' as const,
        paidAt: new Date('2026-10-10T12:00:00.000Z'),
        failureCode: null,
        failureMessage: null,
      }),
    );

    await service.syncPaymentIntent(oldIntent.id, actorUserId);
    await service.syncPaymentIntent(newIntent.id, actorUserId);

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.paymentIntents.map((intent) => intent.status)).toEqual(['PAID', 'PAID']);
  });

  it('does not create a second financial transaction when the new PIX is paid before the old one', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const newIntent = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: oldIntent.provider,
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${oldIntent.id}`,
      },
      actorUserId,
    );

    fake.provider.getPixStatus.mockImplementation((providerTransactionId: string) =>
      Promise.resolve({
        provider: oldIntent.provider,
        providerTransactionId,
        externalStatus: 'paid',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'PAID' as const,
        paidAt: new Date('2026-10-10T12:00:00.000Z'),
        failureCode: null,
        failureMessage: null,
      }),
    );

    await service.syncPaymentIntent(newIntent.id, actorUserId);
    await service.syncPaymentIntent(oldIntent.id, actorUserId);

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.paymentIntents.map((intent) => intent.status)).toEqual(['PAID', 'PAID']);
  });

  it('keeps one financial transaction when FastPIX is paid before the old FastFlow intent', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    Object.assign(fake.paymentIntents[0]!, {
      provider: 'FASTFLOW',
      providerTransactionId: 'fastflow-old-late',
    });
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-paid-first',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: fake.receivable.amount,
      pixCopyPaste: 'fastpix-copy-paste',
      qrCodeData: 'fastpix-qr-code',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    });
    const fastPixIntent = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: 'FASTPIX',
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${oldIntent.id}:FASTPIX`,
      },
      actorUserId,
    );
    fake.provider.getPixStatus.mockImplementation(
      (providerTransactionId: string, provider: 'FASTFLOW' | 'FASTPIX') =>
        Promise.resolve({
          provider,
          providerTransactionId,
          externalStatus: 'paid',
          externalDepixId: null,
          blockchainTxId: null,
          status: 'PAID' as const,
          paidAt: new Date('2026-10-10T12:00:00.000Z'),
          failureCode: null,
          failureMessage: null,
        }),
    );

    await service.syncPaymentIntent(fastPixIntent.id, actorUserId);
    await service.syncPaymentIntent(oldIntent.id, actorUserId);

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.paymentIntents[0]).toMatchObject({ provider: 'FASTFLOW', status: 'PAID' });
    expect(fake.paymentIntents[1]).toMatchObject({ provider: 'FASTPIX', status: 'PAID' });
    expect(fake.transactions).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'PAYMENT_REGISTERED')).toHaveLength(1);
  });

  it('settles a late superseded FastFlow payment and supersedes the open FastPIX sibling locally', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    Object.assign(fake.paymentIntents[0]!, {
      provider: 'FASTFLOW',
      providerTransactionId: 'fastflow-late-paid',
    });
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-open-sibling',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: fake.receivable.amount,
      pixCopyPaste: 'fastpix-copy-paste-history',
      qrCodeData: 'fastpix-qr-code-history',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    });
    const fastPixIntent = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: 'FASTPIX',
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${oldIntent.id}:FASTPIX`,
      },
      actorUserId,
    );
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'FASTFLOW',
      providerTransactionId: 'fastflow-late-paid',
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-10-10T12:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(oldIntent.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({ id: oldIntent.id, status: 'PAID' });
    expect(fake.paymentIntents[1]).toMatchObject({
      id: fastPixIntent.id,
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-open-sibling',
      pixCopyPaste: 'fastpix-copy-paste-history',
      qrCodeData: 'fastpix-qr-code-history',
      status: 'SUPERSEDED',
    });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(
      fake.paymentIntents.filter((intent) => intent.status === 'WAITING_PAYMENT'),
    ).toHaveLength(0);
  });

  it('keeps a normal paid FastPIX replacement and preserves the old FastFlow history', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    Object.assign(fake.paymentIntents[0]!, {
      provider: 'FASTFLOW',
      providerTransactionId: 'fastflow-history',
    });
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-normal-paid',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: fake.receivable.amount,
      pixCopyPaste: 'fastpix-copy-paste',
      qrCodeData: 'fastpix-qr-code',
      expiresAt: new Date('2026-10-10T00:30:00.000Z'),
    });
    const fastPixIntent = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: 'FASTPIX',
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${oldIntent.id}:FASTPIX`,
      },
      actorUserId,
    );
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-normal-paid',
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-10-10T12:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(fastPixIntent.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({
      id: oldIntent.id,
      provider: 'FASTFLOW',
      providerTransactionId: 'fastflow-history',
      status: 'SUPERSEDED',
    });
    expect(fake.paymentIntents[1]).toMatchObject({ id: fastPixIntent.id, status: 'PAID' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('supersedes every open sibling when one of three intents pays', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const secondIntent = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: oldIntent.provider,
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${oldIntent.id}`,
      },
      actorUserId,
    );
    fake.paymentIntents.push({
      ...fake.paymentIntents[1]!,
      id: 'intent-3',
      providerTransactionId: 'mock-provider-3',
      pixCopyPaste: 'third-copy-paste',
      qrCodeData: 'third-qr-code',
      status: 'WAITING_PAYMENT',
    });
    fake.provider.getPixStatus.mockResolvedValue({
      provider: secondIntent.provider,
      providerTransactionId: secondIntent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-10-10T12:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(secondIntent.id, actorUserId);

    expect(fake.paymentIntents.map((intent) => intent.status)).toEqual([
      'SUPERSEDED',
      'PAID',
      'SUPERSEDED',
    ]);
    expect(fake.paymentIntents[2]).toMatchObject({
      providerTransactionId: 'mock-provider-3',
      pixCopyPaste: 'third-copy-paste',
      qrCodeData: 'third-qr-code',
    });
    expect(fake.transactions).toHaveLength(1);
  });

  it('never downgrades a paid sibling when another intent pays later', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const newIntent = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: oldIntent.provider,
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${oldIntent.id}`,
      },
      actorUserId,
    );
    Object.assign(fake.paymentIntents[1]!, {
      status: 'PAID',
      paidAt: new Date('2026-10-10T12:00:00.000Z'),
    });
    fake.provider.getPixStatus.mockResolvedValue({
      provider: oldIntent.provider,
      providerTransactionId: oldIntent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-10-11T12:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(oldIntent.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({ id: oldIntent.id, status: 'PAID' });
    expect(fake.paymentIntents[1]).toMatchObject({ id: newIntent.id, status: 'PAID' });
  });

  it.each(['SUPERSEDED', 'CANCELED', 'EXPIRED', 'REFUNDED'] as const)(
    'preserves %s siblings when another intent pays',
    async (siblingStatus) => {
      const fake = createFinancePrisma();
      const service = createFinanceService(fake);

      const payingIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
      fake.paymentIntents.push({
        ...fake.paymentIntents[0]!,
        id: 'intent-terminal-sibling',
        providerTransactionId: 'terminal-sibling-provider-id',
        status: siblingStatus,
      });
      fake.provider.getPixStatus.mockResolvedValue({
        provider: payingIntent.provider,
        providerTransactionId: payingIntent.providerTransactionId,
        externalStatus: 'paid',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'PAID',
        paidAt: new Date('2026-10-10T12:00:00.000Z'),
        failureCode: null,
        failureMessage: null,
      });

      await service.syncPaymentIntent(payingIntent.id, actorUserId);

      expect(fake.paymentIntents[1]).toMatchObject({
        id: 'intent-terminal-sibling',
        status: siblingStatus,
      });
      expect(fake.transactions).toHaveLength(1);
    },
  );

  it('keeps paidAt, event, transaction, and renewal cycle unique after a late secondary payment', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-10-10');
    fake.clientReference.billingAnchorDay = 10;
    fake.receivable.dueDate = parseBusinessDate('2026-10-10');
    const { cycle } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const newIntent = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: oldIntent.provider,
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${oldIntent.id}`,
      },
      actorUserId,
    );
    fake.provider.getPixStatus.mockImplementation((providerTransactionId: string) =>
      Promise.resolve({
        provider: oldIntent.provider,
        providerTransactionId,
        externalStatus: 'paid',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'PAID' as const,
        paidAt:
          providerTransactionId === newIntent.providerTransactionId
            ? new Date('2026-10-10T12:00:00.000Z')
            : new Date('2026-10-12T12:00:00.000Z'),
        failureCode: null,
        failureMessage: null,
      }),
    );

    await service.syncPaymentIntent(newIntent.id, actorUserId);
    const firstPaidAt = fake.receivable.paidAt;
    await service.syncPaymentIntent(oldIntent.id, actorUserId);

    expect(fake.receivable.paidAt).toBe(firstPaidAt);
    expect(fake.transactions).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'PAYMENT_REGISTERED')).toHaveLength(1);
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
  });

  it('keeps a durable unknown-result reservation when replacement provider creation fails', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockRejectedValueOnce(new Error('provider unavailable'));

    await expect(
      service.replaceReceivablePix(
        fake.receivable.id,
        {
          provider: previous.provider,
          expectedCurrentIntentId: previous.id,
          idempotencyKey: `pix-replace:${previous.id}`,
        },
        actorUserId,
      ),
    ).rejects.toThrow('provider unavailable');

    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.paymentIntents[0]).toMatchObject({ id: previous.id, status: 'SUPERSEDED' });
    expect(fake.paymentIntents[1]).toMatchObject({
      provider: previous.provider,
      status: 'CREATED',
    });
    expect(fake.paymentIntents[1]!.providerTransactionId).toBeNull();
    expect(fake.paymentIntents[1]!.pixCopyPaste).toBeNull();
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('does not recreate an uncertain replacement and reconciles the reserved intent in place', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockClear();
    const idempotencyKey = `pix-replace:${fake.receivable.id}:${previous.id}:timeout`;
    fake.provider.createPix.mockRejectedValueOnce(
      new Error('network timeout after provider accepted the charge'),
    );

    await expect(
      service.replaceReceivablePix(
        fake.receivable.id,
        { provider: previous.provider, expectedCurrentIntentId: previous.id, idempotencyKey },
        actorUserId,
      ),
    ).rejects.toThrow('network timeout');

    await expect(
      service.replaceReceivablePix(
        fake.receivable.id,
        { provider: previous.provider, expectedCurrentIntentId: previous.id, idempotencyKey },
        actorUserId,
      ),
    ).rejects.toThrow('resultado remoto desconhecido');
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);

    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({
        provider: previous.provider,
        providerTransactionId: 'provider-created-during-timeout',
        amount: fake.receivable.amount,
        pixCopyPaste: 'new-copy-paste-from-provider',
      }),
    );
    const reconciled = await service.reconcileReceivablePix(
      fake.receivable.id,
      {
        provider: previous.provider,
        providerTransactionId: 'provider-created-during-timeout',
        reason: 'Provider confirmou a cobranca criada durante timeout.',
      },
      actorUserId,
    );

    expect(reconciled).toMatchObject({
      id: fake.paymentIntents[1]!.id,
      providerTransactionId: 'provider-created-during-timeout',
      pixCopyPaste: 'new-copy-paste-from-provider',
      status: 'WAITING_PAYMENT',
    });
    expect(reconciled.pixCopyPaste).not.toBe(previous.pixCopyPaste);
    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.transactions).toHaveLength(0);
  });

  it('preserves the reservation when final persistence fails after provider success', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const originalUpdateMany = fake.prisma.paymentIntent.updateMany;
    fake.prisma.paymentIntent.updateMany = vi.fn(
      (args: {
        where: {
          id?: string | { not: string };
          receivableId?: string;
          status?: { in?: string[]; not?: string };
        };
        data: Record<string, unknown>;
      }) => {
        if ('providerTransactionId' in args.data) {
          throw new Error('forced local persistence failure');
        }
        return originalUpdateMany(args);
      },
    );

    await expect(
      service.replaceReceivablePix(
        fake.receivable.id,
        {
          provider: previous.provider,
          expectedCurrentIntentId: previous.id,
          idempotencyKey: `pix-replace:${previous.id}`,
        },
        actorUserId,
      ),
    ).rejects.toThrow('forced local persistence failure');

    expect(fake.provider.createPix).toHaveBeenCalledTimes(2);
    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.paymentIntents[0]).toMatchObject({ id: previous.id, status: 'SUPERSEDED' });
    expect(fake.paymentIntents[1]).toMatchObject({
      provider: previous.provider,
      status: 'CREATED',
    });
    expect(fake.paymentIntents[1]!.providerTransactionId).toBeNull();
    expect(fake.paymentIntents[1]!.pixCopyPaste).toBeNull();
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('keeps double-click replacement idempotent with the same key', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockClear();
    const idempotencyKey = `pix-replace:${fake.receivable.id}:${previous.id}`;

    const [first, second] = await Promise.all([
      service.replaceReceivablePix(
        fake.receivable.id,
        { provider: previous.provider, expectedCurrentIntentId: previous.id, idempotencyKey },
        actorUserId,
      ),
      service.replaceReceivablePix(
        fake.receivable.id,
        { provider: previous.provider, expectedCurrentIntentId: previous.id, idempotencyKey },
        actorUserId,
      ),
    ]);

    expect(second.id).toBe(first.id);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.paymentIntents).toHaveLength(2);
  });

  it('blocks a second replacement with a different key before creating another provider PIX', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockClear();

    await expect(
      service.replaceReceivablePix(
        fake.receivable.id,
        {
          provider: previous.provider,
          expectedCurrentIntentId: previous.id,
          idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}:a`,
        },
        actorUserId,
      ),
    ).resolves.toMatchObject({ status: 'WAITING_PAYMENT' });

    await expect(
      service.replaceReceivablePix(
        fake.receivable.id,
        {
          provider: previous.provider,
          expectedCurrentIntentId: previous.id,
          idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}:b`,
        },
        actorUserId,
      ),
    ).rejects.toThrow('PIX atual mudou');

    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.paymentIntents.filter((intent) => intent.status === 'SUPERSEDED')).toHaveLength(1);
    expect(
      fake.paymentIntents.filter((intent) => intent.status === 'WAITING_PAYMENT'),
    ).toHaveLength(1);
    expect(fake.paymentIntents).toHaveLength(2);
  });

  it('replays repeated replacement without an explicit idempotency key safely', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockClear();

    const first = await service.replaceReceivablePix(
      fake.receivable.id,
      { provider: previous.provider, expectedCurrentIntentId: previous.id },
      actorUserId,
    );
    const replay = await service.replaceReceivablePix(
      fake.receivable.id,
      { provider: previous.provider, expectedCurrentIntentId: previous.id },
      actorUserId,
    );

    expect(replay.id).toBe(first.id);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.paymentIntents.filter((intent) => intent.status === 'SUPERSEDED')).toHaveLength(1);
    expect(
      fake.paymentIntents.filter((intent) => intent.status === 'WAITING_PAYMENT'),
    ).toHaveLength(1);
  });

  it('blocks a third replacement attempt before creating another provider PIX', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockClear();

    await expect(
      service.replaceReceivablePix(
        fake.receivable.id,
        {
          provider: previous.provider,
          expectedCurrentIntentId: previous.id,
          idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}:a`,
        },
        actorUserId,
      ),
    ).resolves.toMatchObject({ status: 'WAITING_PAYMENT' });

    await Promise.all([
      expect(
        service.replaceReceivablePix(
          fake.receivable.id,
          {
            provider: previous.provider,
            expectedCurrentIntentId: previous.id,
            idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}:b`,
          },
          actorUserId,
        ),
      ).rejects.toThrow('PIX atual mudou'),
      expect(
        service.replaceReceivablePix(
          fake.receivable.id,
          {
            provider: previous.provider,
            expectedCurrentIntentId: previous.id,
            idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}:c`,
          },
          actorUserId,
        ),
      ).rejects.toThrow('PIX atual mudou'),
    ]);

    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(
      fake.paymentIntents.filter((intent) => intent.status === 'WAITING_PAYMENT'),
    ).toHaveLength(1);
    expect(fake.paymentIntents).toHaveLength(2);
  });

  it('allows a later legitimate replacement when the expected current intent advances', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const first = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockClear();

    const second = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: first.provider,
        expectedCurrentIntentId: first.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${first.id}`,
      },
      actorUserId,
    );
    const secondPreview = await service.previewReceivablePixReplacement(fake.receivable.id, {
      provider: second.provider,
    });
    const third = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: second.provider,
        expectedCurrentIntentId: second.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${second.id}`,
      },
      actorUserId,
    );

    expect(secondPreview).toMatchObject({
      replaceable: true,
      currentIntent: { id: second.id, status: 'WAITING_PAYMENT' },
    });
    expect(third.id).not.toBe(second.id);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(2);
    expect(fake.paymentIntents.map((intent) => intent.status)).toEqual([
      'SUPERSEDED',
      'SUPERSEDED',
      'WAITING_PAYMENT',
    ]);
    expect(
      fake.paymentIntents.filter(
        (intent) => intent.status === 'CREATED' || intent.status === 'WAITING_PAYMENT',
      ),
    ).toHaveLength(1);
  });

  it('keeps one financial transaction when multiple attempts in a replacement chain are paid', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const first = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const second = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: first.provider,
        expectedCurrentIntentId: first.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${first.id}`,
      },
      actorUserId,
    );
    const third = await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: second.provider,
        expectedCurrentIntentId: second.id,
        idempotencyKey: `pix-replace:${fake.receivable.id}:${second.id}`,
      },
      actorUserId,
    );

    fake.provider.getPixStatus.mockImplementation((providerTransactionId: string) =>
      Promise.resolve({
        provider: first.provider,
        providerTransactionId,
        externalStatus: 'paid',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'PAID' as const,
        paidAt: new Date('2026-10-10T12:00:00.000Z'),
        failureCode: null,
        failureMessage: null,
      }),
    );

    await service.syncPaymentIntent(first.id, actorUserId);
    await service.syncPaymentIntent(second.id, actorUserId);
    await service.syncPaymentIntent(third.id, actorUserId);

    expect(fake.paymentIntents.map((intent) => intent.status)).toEqual(['PAID', 'PAID', 'PAID']);
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('serializes normal create and replacement for the same receivable', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const previous = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.createPix.mockClear();

    const [replacement] = await Promise.all([
      service.replaceReceivablePix(
        fake.receivable.id,
        {
          provider: previous.provider,
          expectedCurrentIntentId: previous.id,
          idempotencyKey: `pix-replace:${fake.receivable.id}:${previous.id}`,
        },
        actorUserId,
      ),
      service.createReceivablePix(fake.receivable.id, actorUserId),
    ]);

    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.paymentIntents).toHaveLength(2);
    expect(
      fake.paymentIntents.filter((intent) => intent.status === 'WAITING_PAYMENT'),
    ).toHaveLength(1);
    expect(replacement.status).toBe('WAITING_PAYMENT');
  });

  it('blocks normal PIX reconciliation while the original replacement intent is active', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    await createFastFlowWaitingPix(service, fake);

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
    });

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(
      expect.objectContaining({ code: 'ACTIVE_INTENT_EXISTS' }),
    );
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
    expect(fake.paymentIntents).toHaveLength(1);
  });

  it('previews replacement recovery for the 75148 to 75739 case without writes', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );

    const preview = await service.previewReceivablePixReplacementRecovery(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
    });

    expect(preview).toMatchObject({
      recoverable: true,
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
      expectedCurrentIntentId: current.id,
      currentIntent: { id: current.id, providerTransactionId: '75148' },
      external: { providerTransactionId: '75739', status: 'WAITING_PAYMENT', amount: '30.00' },
      blockers: [],
    });
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it('keeps replacement recovery preview strictly read-only with explicit write counters', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );
    let paymentIntentCreates = 0;
    let paymentIntentUpdates = 0;
    let receivableUpdates = 0;
    let transactionCreates = 0;
    let clientEventCreates = 0;
    const originalPaymentIntentCreate = fake.prisma.paymentIntent.create;
    const originalPaymentIntentUpdate = fake.prisma.paymentIntent.update;
    const originalReceivableUpdate = fake.prisma.receivable.update;
    const originalTransactionCreate = fake.prisma.financialTransaction.create;
    const originalClientEventCreate = fake.tx.clientEvent.create;
    fake.prisma.paymentIntent.create = (args) => {
      paymentIntentCreates += 1;
      return originalPaymentIntentCreate(args);
    };
    fake.prisma.paymentIntent.update = (args) => {
      paymentIntentUpdates += 1;
      return originalPaymentIntentUpdate(args);
    };
    fake.prisma.receivable.update = (args) => {
      receivableUpdates += 1;
      return originalReceivableUpdate(args);
    };
    fake.prisma.financialTransaction.create = (args) => {
      transactionCreates += 1;
      return originalTransactionCreate(args);
    };
    fake.tx.clientEvent.create = (args) => {
      clientEventCreates += 1;
      return originalClientEventCreate(args);
    };

    const preview = await service.previewReceivablePixReplacementRecovery(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: 75739 as never,
    });

    expect(preview.recoverable).toBe(true);
    expect(preview.providerTransactionId).toBe('75739');
    expect(paymentIntentCreates).toBe(0);
    expect(paymentIntentUpdates).toBe(0);
    expect(receivableUpdates).toBe(0);
    expect(transactionCreates).toBe(0);
    expect(clientEventCreates).toBe(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it('recovers the 75148 to 75739 waiting-payment replacement without creating or canceling PIX', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    const currentStored = { ...fake.paymentIntents[0] };
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );

    const recovered = await service.recoverReceivablePixReplacement(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );

    expect(recovered).toMatchObject({
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
      status: 'WAITING_PAYMENT',
      amount: '30.00',
    });
    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.paymentIntents[0]).toMatchObject({
      id: currentStored.id,
      provider: currentStored.provider,
      providerTransactionId: currentStored.providerTransactionId,
      pixCopyPaste: currentStored.pixCopyPaste,
      qrCodeData: currentStored.qrCodeData,
      externalStatus: currentStored.externalStatus,
      amount: currentStored.amount,
      status: 'SUPERSEDED',
    });
    expect(fake.paymentIntents[1]).toMatchObject({
      receivableId: fake.receivable.id,
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
      status: 'WAITING_PAYMENT',
      amount: fake.receivable.amount,
    });
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it('recovers a paid replacement through existing settlement', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({
        providerTransactionId: '75739',
        externalStatus: 'paid',
        status: 'PAID',
        paidAt: new Date('2026-09-24T01:00:00.000Z'),
      }),
    );

    const recovered = await service.recoverReceivablePixReplacement(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );

    expect(recovered.status).toBe('PAID');
    expect(fake.paymentIntents).toHaveLength(2);
    expect(fake.paymentIntents[0]).toMatchObject({ id: current.id, status: 'SUPERSEDED' });
    expect(fake.paymentIntents[1]).toMatchObject({
      providerTransactionId: '75739',
      status: 'PAID',
    });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it.each(['EXPIRED', 'CANCELED', 'FAILED', 'REFUNDED'] as const)(
    'blocks replacement recovery for terminal provider status %s',
    async (status) => {
      const fake = createFinancePrisma();
      const service = createFinanceService(fake);
      const current = await createFastFlowWaitingPix(service, fake);
      fake.provider.getPixTransaction.mockResolvedValue(
        reconciliationTransaction({
          providerTransactionId: '75739',
          externalStatus: status.toLowerCase(),
          status,
          pixCopyPaste: null,
          qrCodeData: null,
        }),
      );

      const preview = await service.previewReceivablePixReplacementRecovery(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
      });

      expect(preview.recoverable).toBe(false);
      expect(preview.expectedCurrentIntentId).toBe(current.id);
      expect(preview.blockers).toContainEqual(
        expect.objectContaining({ code: 'TERMINAL_STATUS_NOT_RECOVERABLE' }),
      );
      await expect(
        service.recoverReceivablePixReplacement(
          fake.receivable.id,
          {
            provider: 'FASTFLOW',
            providerTransactionId: '75739',
            expectedCurrentIntentId: current.id,
          },
          actorUserId,
        ),
      ).rejects.toThrow(ConflictException);
      expect(fake.paymentIntents).toHaveLength(1);
      expect(fake.paymentIntents[0]!.status).toBe('WAITING_PAYMENT');
      expect(fake.transactions).toHaveLength(0);
      expect(fake.provider.createPix).not.toHaveBeenCalled();
      expect(fake.provider.cancelPix).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'unknown status',
      reconciliationTransaction({ providerTransactionId: '75739', externalStatus: 'mystery' }),
    ],
    [
      'amount mismatch',
      reconciliationTransaction({
        providerTransactionId: '75739',
        amount: new Prisma.Decimal('31.00'),
      }),
    ],
    ['id mismatch', reconciliationTransaction({ providerTransactionId: '99999' })],
  ])('blocks replacement recovery on %s', async (_label, transaction) => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(transaction);

    await expect(
      service.recoverReceivablePixReplacement(
        fake.receivable.id,
        {
          provider: 'FASTFLOW',
          providerTransactionId: '75739',
          expectedCurrentIntentId: current.id,
        },
        actorUserId,
      ),
    ).rejects.toThrow(ConflictException);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]!.status).toBe('WAITING_PAYMENT');
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it.each(['29.99', '30.01'])(
    'blocks replacement recovery when B amount is %s for a 30.00 receivable',
    async (amount) => {
      const fake = createFinancePrisma();
      const service = createFinanceService(fake);
      const current = await createFastFlowWaitingPix(service, fake);
      fake.provider.getPixTransaction.mockResolvedValue(
        reconciliationTransaction({
          providerTransactionId: '75739',
          amount: new Prisma.Decimal(amount),
        }),
      );

      const preview = await service.previewReceivablePixReplacementRecovery(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
      });

      expect(preview.recoverable).toBe(false);
      expect(preview.blockers).toContainEqual(expect.objectContaining({ code: 'AMOUNT_MISMATCH' }));
      await expect(
        service.recoverReceivablePixReplacement(
          fake.receivable.id,
          {
            provider: 'FASTFLOW',
            providerTransactionId: '75739',
            expectedCurrentIntentId: current.id,
          },
          actorUserId,
        ),
      ).rejects.toThrow(ConflictException);
      expect(fake.paymentIntents).toHaveLength(1);
      expect(fake.paymentIntents[0]!.status).toBe('WAITING_PAYMENT');
      expect(fake.receivable.status).toBe('PENDENTE');
      expect(fake.transactions).toHaveLength(0);
    },
  );

  it('handles duplicate replacement recovery without creating a second local B intent', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );

    const first = await service.recoverReceivablePixReplacement(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );
    const second = await service.recoverReceivablePixReplacement(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );

    expect(second.id).toBe(first.id);
    expect(
      fake.paymentIntents.filter((intent) => intent.providerTransactionId === '75739'),
    ).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it('blocks replacement recovery when B already belongs to another receivable', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.paymentIntents.push({
      id: 'intent-other-receivable',
      receivableId: 'other-receivable-id',
      paymentGroupId: null,
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'other-pix-copy-paste',
      qrCodeData: 'other-qr-code-data',
      expiresAt: new Date('2026-09-24T01:00:00.000Z'),
      paidAt: null,
      lastSyncAt: null,
      failureCode: null,
      failureMessage: null,
      createdAt: new Date('2026-09-24T00:00:00.000Z'),
      updatedAt: new Date('2026-09-24T00:00:00.000Z'),
    });

    await expect(
      service.recoverReceivablePixReplacement(
        fake.receivable.id,
        {
          provider: 'FASTFLOW',
          providerTransactionId: '75739',
          expectedCurrentIntentId: current.id,
        },
        actorUserId,
      ),
    ).rejects.toThrow('Ja existe intencao local para esta transacao do provider.');
    expect(fake.paymentIntents[0]).toMatchObject({ id: current.id, status: 'WAITING_PAYMENT' });
    expect(
      fake.paymentIntents.filter((intent) => intent.providerTransactionId === '75739'),
    ).toHaveLength(1);
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
    expect(fake.transactions).toHaveLength(0);
  });

  it('blocks replacement recovery before writes when the expected current intent changed', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.createPix.mockResolvedValueOnce({
      provider: 'FASTFLOW',
      providerTransactionId: '88888',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: fake.receivable.amount,
      pixCopyPaste: 'pix-88888',
      qrCodeData: 'qr-88888',
      expiresAt: new Date('2026-09-24T02:00:00.000Z'),
    } as never);
    await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );

    await expect(
      service.recoverReceivablePixReplacement(
        fake.receivable.id,
        {
          provider: 'FASTFLOW',
          providerTransactionId: '75739',
          expectedCurrentIntentId: current.id,
        },
        actorUserId,
      ),
    ).rejects.toThrow('PIX atual mudou');
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
    expect(
      fake.paymentIntents.filter((intent) => intent.providerTransactionId === '75739'),
    ).toHaveLength(0);
  });

  it('serializes double replacement recovery to one B intent', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );

    await Promise.all([
      service.recoverReceivablePixReplacement(
        fake.receivable.id,
        {
          provider: 'FASTFLOW',
          providerTransactionId: '75739',
          expectedCurrentIntentId: current.id,
        },
        actorUserId,
      ),
      service.recoverReceivablePixReplacement(
        fake.receivable.id,
        {
          provider: 'FASTFLOW',
          providerTransactionId: '75739',
          expectedCurrentIntentId: current.id,
        },
        actorUserId,
      ),
    ]);

    expect(
      fake.paymentIntents.filter((intent) => intent.providerTransactionId === '75739'),
    ).toHaveLength(1);
    expect(
      fake.paymentIntents.filter((intent) => intent.status === 'WAITING_PAYMENT'),
    ).toHaveLength(1);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it('keeps replacement recovery and normal replacement from both winning operational state', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );

    await service.recoverReceivablePixReplacement(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );

    await expect(
      service.replaceReceivablePix(
        fake.receivable.id,
        {
          provider: 'FASTFLOW',
          expectedCurrentIntentId: current.id,
        },
        actorUserId,
      ),
    ).rejects.toThrow('PIX atual mudou');
    expect(
      fake.paymentIntents.filter((intent) => intent.providerTransactionId === '75739'),
    ).toHaveLength(1);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it('keeps replacement recovery and reconciliation from duplicating B', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );

    const recovered = await service.recoverReceivablePixReplacement(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );
    const reconciled = await service.reconcileReceivablePix(
      fake.receivable.id,
      { provider: 'FASTFLOW', providerTransactionId: '75739' },
      actorUserId,
    );

    expect(reconciled.id).toBe(recovered.id);
    expect(
      fake.paymentIntents.filter((intent) => intent.providerTransactionId === '75739'),
    ).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
  });

  it('syncs recovered waiting-payment B to paid through existing settlement', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );
    fake.provider.getPixStatus.mockResolvedValue(
      reconciliationTransaction({
        providerTransactionId: '75739',
        externalStatus: 'paid',
        status: 'PAID',
        paidAt: new Date('2026-09-24T01:00:00.000Z'),
      }),
    );
    const recovered = await service.recoverReceivablePixReplacement(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );

    await service.syncPaymentIntent(recovered.id, actorUserId);
    await service.syncPaymentIntent(recovered.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({ id: current.id, status: 'SUPERSEDED' });
    expect(fake.paymentIntents[1]).toMatchObject({ id: recovered.id, status: 'PAID' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('processes webhook after recovered waiting-payment B and keeps sync replay idempotent', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );
    fake.provider.getPixStatus.mockResolvedValue(
      reconciliationTransaction({
        providerTransactionId: '75739',
        externalStatus: 'paid',
        status: 'PAID',
        paidAt: new Date('2026-09-24T01:00:00.000Z'),
      }),
    );
    const recovered = await service.recoverReceivablePixReplacement(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
        expectedCurrentIntentId: current.id,
      },
      actorUserId,
    );
    const rawPayload = JSON.stringify({
      event: 'transaction.paid',
      id: '75739',
      status: 'paid',
      payment_provider: 'fastflow',
    });

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );
    await service.syncPaymentIntent(recovered.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({ id: current.id, status: 'SUPERSEDED' });
    expect(fake.paymentIntents[1]).toMatchObject({ id: recovered.id, status: 'PAID' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookEvents).toHaveLength(1);
  });

  it('rolls back replacement recovery local writes when creating B fails', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '75739' }),
    );
    const originalCreate = fake.prisma.paymentIntent.create;
    fake.prisma.paymentIntent.create = (args) => {
      if (args.data.providerTransactionId === '75739') {
        throw new Error('forced recovery persistence failure');
      }
      return originalCreate(args);
    };

    await expect(
      service.recoverReceivablePixReplacement(
        fake.receivable.id,
        {
          provider: 'FASTFLOW',
          providerTransactionId: '75739',
          expectedCurrentIntentId: current.id,
        },
        actorUserId,
      ),
    ).rejects.toThrow('forced recovery persistence failure');
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]).toMatchObject({ id: current.id, status: 'WAITING_PAYMENT' });
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it('blocks replacement recovery for grouped PIX and paid or canceled receivables', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    await createFastFlowWaitingPix(service, fake);
    fake.paymentIntents[0]!.paymentGroupId = 'group-1';

    const grouped = await service.previewReceivablePixReplacementRecovery(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75739',
    });

    expect(grouped.recoverable).toBe(false);
    expect(grouped.blockers).toContainEqual(
      expect.objectContaining({ code: 'GROUPED_PIX_NOT_SUPPORTED' }),
    );
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();

    for (const status of ['PAGO', 'CANCELADO'] as const) {
      fake.receivable.status = status;
      const preview = await service.previewReceivablePixReplacementRecovery(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '75739',
      });
      expect(preview.recoverable).toBe(false);
    }
  });

  it.each([
    ['400', new BadRequestException('provider 400')],
    ['401', new BadGatewayException('provider 401')],
    ['403', new BadGatewayException('provider 403')],
    ['409', new ConflictException('provider 409')],
    ['429', new BadGatewayException('provider 429')],
    ['500', new BadGatewayException('provider 500')],
    ['timeout', new Error('provider timeout')],
  ])('keeps replacement recovery write-free on provider error %s', async (_label, error) => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const current = await createFastFlowWaitingPix(service, fake);
    fake.provider.getPixTransaction.mockRejectedValue(error);

    await expect(
      service.recoverReceivablePixReplacement(
        fake.receivable.id,
        {
          provider: 'FASTFLOW',
          providerTransactionId: '75739',
          expectedCurrentIntentId: current.id,
        },
        actorUserId,
      ),
    ).rejects.toThrow();
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]!.status).toBe('WAITING_PAYMENT');
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.provider.cancelPix).not.toHaveBeenCalled();
  });

  it('keeps a superseded PIX superseded when sync still returns waiting payment', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: oldIntent.provider,
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${oldIntent.id}`,
      },
      actorUserId,
    );
    fake.provider.getPixStatus.mockResolvedValue({
      provider: oldIntent.provider,
      providerTransactionId: oldIntent.providerTransactionId,
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      paidAt: null,
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(oldIntent.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({
      id: oldIntent.id,
      status: 'SUPERSEDED',
      externalStatus: 'pending',
    });
    expect(
      fake.paymentIntents.filter((intent) => intent.status === 'WAITING_PAYMENT'),
    ).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
  });

  it('rejects mock confirmation for real payment providers', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';

    await expect(service.confirmMockPaymentIntent(intent.id, actorUserId)).rejects.toThrow(
      'Confirmacao mock permitida apenas para provider MOCK.',
    );
    expect(fake.provider.markPixPaid).not.toHaveBeenCalled();
    expect(fake.transactions).toHaveLength(0);
  });

  it('blocks mock confirmation in production before touching provider state', async () => {
    const fake = createFinancePrisma();
    const config = {
      get: vi.fn((key: string) => (key === 'NODE_ENV' ? 'production' : undefined)),
    };
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);

    await expect(service.confirmMockPaymentIntent(intent.id, actorUserId)).rejects.toThrow(
      'Intencao de pagamento nao encontrada.',
    );
    expect(fake.provider.markPixPaid).not.toHaveBeenCalled();
    expect(fake.transactions).toHaveLength(0);
  });

  it('confirms mock paid through provider sync and creates one financial write-off with timeline', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      status: 'PAID',
      paidAt: new Date('2026-10-10T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    const paid = await service.syncPaymentIntent(intent.id, actorUserId);

    expect(paid.status).toBe('PAID');
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-10-10'));
    expect(fake.transactions).toHaveLength(1);
    expect(fake.transactions[0]).toMatchObject({
      origin: 'RECEIVABLE_PAYMENT',
      receivableId: fake.receivable.id,
      categoryId: fake.entryCategory.id,
    });
    expect(
      fake.events.filter(
        (event) =>
          event.type === 'PAYMENT_REGISTERED' &&
          typeof event.metadata === 'object' &&
          event.metadata !== null &&
          'paymentIntentId' in event.metadata &&
          event.metadata.paymentIntentId === intent.id,
      ),
    ).toHaveLength(1);
  });

  it('syncs a payment intent using the string provider transaction ID contract', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = '75148';
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      paidAt: null,
      failureCode: null,
      failureMessage: null,
    });

    await expect(service.syncPaymentIntent(intent.id, actorUserId)).resolves.toMatchObject({
      providerTransactionId: '75148',
      status: 'WAITING_PAYMENT',
    });
    expect(fake.provider.getPixStatus).toHaveBeenCalledWith('75148', 'FASTFLOW');
  });

  it('preserves an existing PIX when provider rejects sync credentials', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = '75148';
    fake.provider.getPixStatus.mockRejectedValueOnce(
      new BadGatewayException('Credencial do provider invalida ou nao autorizada.'),
    );

    await expect(service.syncPaymentIntent(intent.id, actorUserId)).rejects.toThrow(
      BadGatewayException,
    );

    expect(fake.paymentIntents.at(0)).toMatchObject({
      status: 'WAITING_PAYMENT',
      externalStatus: 'pending',
    });
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('cancels a pending PIX after provider confirmation without paying the receivable', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = '75148';
    fake.provider.cancelPix.mockResolvedValue({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'cancelled',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'CANCELED',
      paidAt: null,
      failureCode: null,
      failureMessage: null,
    });

    const canceled = await service.cancelPaymentIntent(intent.id, actorUserId);

    expect(fake.provider.cancelPix).toHaveBeenCalledWith('75148', 'FASTFLOW');
    expect(canceled).toMatchObject({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      status: 'CANCELED',
    });
    expect(fake.paymentIntents.at(0)).toMatchObject({
      status: 'CANCELED',
      externalStatus: 'cancelled',
    });
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.receivable.paidAt).toBeNull();
    expect(fake.transactions).toHaveLength(0);
  });

  it('preserves local PIX state when provider rejects cancellation', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = '75148';
    fake.provider.cancelPix.mockRejectedValue(new BadRequestException('Transação já expirada.'));

    await expect(service.cancelPaymentIntent(intent.id, actorUserId)).rejects.toThrow(
      'Transação já expirada.',
    );

    expect(fake.paymentIntents.at(0)).toMatchObject({
      status: 'WAITING_PAYMENT',
      externalStatus: 'pending',
    });
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.receivable.paidAt).toBeNull();
    expect(fake.transactions).toHaveLength(0);
  });

  it('resolves a payment intent PIX copy only when the current intent is usable', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    Object.assign(fake.paymentIntents.at(0)!, {
      expiresAt: new Date('2099-10-10T00:30:00.000Z'),
      pixCopyPaste: 'MOCK-PIX-COPY',
      status: 'WAITING_PAYMENT',
    });

    await expect(service.resolvePaymentIntentPixCopy(intent.id)).resolves.toEqual({
      available: true,
      pixCopyPaste: 'MOCK-PIX-COPY',
      status: 'WAITING_PAYMENT',
      expiresAt: '2099-10-10T00:30:00.000Z',
      isExpired: false,
    });
    expect(fake.provider.getPixStatus).not.toHaveBeenCalled();
  });

  it('does not expose a PIX copy for an intent without a CRM receivable or payment group scope', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    fake.paymentIntents.push({
      id: 'orphan-intent',
      receivableId: null,
      paymentGroupId: null,
      provider: 'MOCK',
      providerTransactionId: 'mock-orphan',
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('50.00'),
      pixCopyPaste: 'ORPHAN-PIX-COPY',
      qrCodeData: null,
      expiresAt: new Date('2099-10-10T00:30:00.000Z'),
      paidAt: null,
      lastSyncAt: null,
      failureCode: null,
      failureMessage: null,
      createdAt: new Date('2026-10-10T00:00:00.000Z'),
      updatedAt: new Date('2026-10-10T00:00:00.000Z'),
    });

    await expect(service.resolvePaymentIntentPixCopy('orphan-intent')).rejects.toThrow(
      NotFoundException,
    );
    expect(JSON.stringify(fake.paymentIntents.at(-1))).toContain('ORPHAN-PIX-COPY');
    expect(fake.provider.getPixStatus).not.toHaveBeenCalled();
  });

  it('does not expose a PIX copy when the intent is expired or superseded', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    Object.assign(fake.paymentIntents.at(0)!, {
      expiresAt: new Date('2099-10-10T00:30:00.000Z'),
      pixCopyPaste: 'MOCK-PIX-COPY',
      status: 'SUPERSEDED',
    });

    await expect(service.resolvePaymentIntentPixCopy(intent.id)).resolves.toEqual({
      available: false,
      pixCopyPaste: null,
      status: 'SUPERSEDED',
      expiresAt: '2099-10-10T00:30:00.000Z',
      isExpired: true,
    });
  });

  it('does not expose a PIX copy when the intent is canceled, terminal, or missing copy data', async () => {
    const scenarios = [
      { status: 'CANCELED', pixCopyPaste: 'MOCK-PIX-COPY', isExpired: true },
      { status: 'PAID', pixCopyPaste: 'MOCK-PIX-COPY', isExpired: false },
      { status: 'WAITING_PAYMENT', pixCopyPaste: null, isExpired: false },
    ] as const;

    for (const scenario of scenarios) {
      const fake = createFinancePrisma();
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
      );
      const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
      Object.assign(fake.paymentIntents.at(0)!, {
        expiresAt: new Date('2099-10-10T00:30:00.000Z'),
        pixCopyPaste: scenario.pixCopyPaste,
        status: scenario.status,
      });

      await expect(service.resolvePaymentIntentPixCopy(intent.id)).resolves.toMatchObject({
        available: false,
        pixCopyPaste: null,
        status: scenario.status,
        isExpired: scenario.isExpired,
      });
    }
  });

  it('resolves PIX copy without mutating or syncing the payment intent', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const update = vi.spyOn(fake.prisma.paymentIntent, 'update');
    const updateMany = vi.spyOn(fake.prisma.paymentIntent, 'updateMany');
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    Object.assign(fake.paymentIntents.at(0)!, {
      expiresAt: new Date('2099-10-10T00:30:00.000Z'),
      pixCopyPaste: 'MOCK-PIX-COPY',
      status: 'WAITING_PAYMENT',
    });
    update.mockClear();
    updateMany.mockClear();

    await service.resolvePaymentIntentPixCopy(intent.id);

    expect(update).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(fake.provider.getPixStatus).not.toHaveBeenCalled();
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
  });

  it('preserves local state when reconciliation preview provider credentials are rejected', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockRejectedValueOnce(
      new BadGatewayException('Credencial do provider invalida ou nao autorizada.'),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.previewReceivablePixReconciliation(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
      }),
    ).rejects.toThrow(BadGatewayException);

    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('preserves local state when reconciliation confirm provider credentials are rejected', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockRejectedValueOnce(
      new BadGatewayException('Credencial do provider invalida ou nao autorizada.'),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'FASTFLOW', providerTransactionId: '75148' },
        actorUserId,
      ),
    ).rejects.toThrow(BadGatewayException);

    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('previews an orphan external PIX without local writes', async () => {
    const fake = createFinancePrisma();
    fake.receivable.id = '0699aa7a-23d0-4463-9501-daf92c930bea';
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'pending',
      externalDepixId: 'depix-75148',
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: 'qr-code-data',
      expiresAt: new Date('2026-09-24T01:00:00.000Z'),
      paidAt: null,
      failureCode: null,
      failureMessage: null,
    });
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: 75148 as never,
    });

    expect(preview).toMatchObject({
      adoptable: true,
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      external: {
        providerTransactionId: '75148',
        status: 'WAITING_PAYMENT',
        amount: '30.00',
        hasPixCopyPaste: true,
        hasQrCodeData: true,
      },
      impact: [
        'Criar PaymentIntent local',
        'Manter Receivable PENDENTE',
        'Nao criar PIX novo',
        'Nao criar FinancialTransaction',
      ],
    });
    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.transactions).toHaveLength(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it('blocks PIX reconciliation preview on amount mismatch', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('31.00'),
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: null,
      expiresAt: null,
      paidAt: null,
      failureCode: null,
      failureMessage: null,
    });
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
    });

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(expect.objectContaining({ code: 'AMOUNT_MISMATCH' }));
    expect(fake.paymentIntents).toHaveLength(0);
  });

  it.each([
    ['29.99', 'AMOUNT_MISMATCH'],
    ['30.01', 'AMOUNT_MISMATCH'],
  ])('blocks PIX reconciliation preview when provider amount is %s', async (amount, code) => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ amount: new Prisma.Decimal(amount) }),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
    });

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(expect.objectContaining({ code }));
    expect(fake.paymentIntents).toHaveLength(0);
  });

  it('blocks PIX reconciliation preview on provider transaction ID mismatch', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ providerTransactionId: '99999' }),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
    });

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(
      expect.objectContaining({ code: 'TRANSACTION_ID_MISMATCH' }),
    );
    expect(fake.paymentIntents).toHaveLength(0);
  });

  it('rejects empty PIX reconciliation transaction IDs', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.previewReceivablePixReconciliation(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '   ',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['paid', 'PAID' as const],
    ['expired', 'EXPIRED' as const],
  ])('previews reconciliable %s provider status without writes', async (externalStatus, status) => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({
        externalStatus,
        status,
        paidAt: status === 'PAID' ? new Date('2026-09-24T01:00:00.000Z') : null,
      }),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
    });

    expect(preview).toMatchObject({ adoptable: true, external: { status } });
    if (status === 'PAID') {
      expect(preview.impact).toEqual([
        'Criar PaymentIntent local',
        'Processar pagamento pela regra financeira existente',
        'Baixar Receivable',
        'Criar uma FinancialTransaction se ainda nao existir',
      ]);
    } else {
      expect(preview.impact).toEqual([
        'Criar PaymentIntent historico EXPIRED',
        'Manter Receivable PENDENTE',
        'Nao criar PIX novo',
        'Nao criar FinancialTransaction',
      ]);
    }
    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.transactions).toHaveLength(0);
    expect(fake.events).toHaveLength(0);
  });

  it('confirms pending orphan PIX adoption without writing off the receivable', async () => {
    const fake = createFinancePrisma();
    fake.receivable.id = '0699aa7a-23d0-4463-9501-daf92c930bea';
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: 'qr-code-data',
      expiresAt: new Date('2026-09-24T01:00:00.000Z'),
      paidAt: null,
      failureCode: null,
      failureMessage: null,
    });
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const intent = await service.reconcileReceivablePix(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
        reason: 'Reconciliação de PIX criado no provider após falha de persistência local.',
      },
      actorUserId,
    );

    expect(intent).toMatchObject({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      status: 'WAITING_PAYMENT',
      amount: '30.00',
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: 'qr-code-data',
    });
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('reconciles a durable unknown reservation in place with a proven provider transaction', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.paymentIntents.push({
      id: 'intent-unknown-reservation',
      receivableId: fake.receivable.id,
      paymentGroupId: null,
      provider: 'FASTFLOW',
      providerEnvironment: 'PRODUCTION',
      providerCredentialId: 'credential-fastflow',
      providerTransactionId: null,
      externalStatus: null,
      externalDepixId: null,
      blockchainTxId: null,
      status: 'CREATED',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: null,
      qrCodeData: null,
      expiresAt: null,
      paidAt: null,
      lastSyncAt: null,
      failureCode: null,
      failureMessage: null,
      createdAt: new Date('2026-09-24T00:00:00.000Z'),
      updatedAt: new Date('2026-09-24T00:00:00.000Z'),
    });
    fake.provider.getPixTransaction.mockResolvedValue(reconciliationTransaction());
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const intent = await service.reconcileReceivablePix(
      fake.receivable.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
        reason: 'Provider confirmou a transacao da tentativa de resultado desconhecido.',
      },
      actorUserId,
    );

    expect(intent).toMatchObject({
      id: 'intent-unknown-reservation',
      providerTransactionId: '75148',
      status: 'WAITING_PAYMENT',
    });
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
    const reconciliationEvent = fake.events.find(
      (event) => event.type === 'PIX_PAYMENT_INTENT_CREATED',
    );
    expect(reconciliationEvent).toBeDefined();
    expect(reconciliationEvent?.metadata).toMatchObject({
      paymentIntentId: 'intent-unknown-reservation',
      reconciliation: true,
    });
  });

  it('blocks an unknown reservation when the operator selects another provider', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.paymentIntents.push({
      id: 'intent-fastflow-unknown',
      receivableId: fake.receivable.id,
      paymentGroupId: null,
      provider: 'FASTFLOW',
      providerEnvironment: 'PRODUCTION',
      providerCredentialId: 'credential-fastflow',
      providerTransactionId: null,
      status: 'CREATED',
      amount: fake.receivable.amount,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = createFinanceService(fake);

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTPAY',
      providerTransactionId: 'fastpay-other-provider',
    });

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(
      expect.objectContaining({ code: 'RESERVATION_PROVIDER_MISMATCH' }),
    );
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
    expect(fake.paymentIntents).toHaveLength(1);
  });

  it('blocks reconciliation when the active Fast provider credential changed', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.paymentIntents.push({
      id: 'intent-fastflow-old-credential',
      receivableId: fake.receivable.id,
      paymentGroupId: null,
      provider: 'FASTFLOW',
      providerEnvironment: 'PRODUCTION',
      providerCredentialId: 'credential-fastflow-before-rotation',
      providerTransactionId: null,
      status: 'CREATED',
      amount: fake.receivable.amount,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ amount: fake.receivable.amount }),
    );
    const service = createFinanceService(fake);

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
    });

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(
      expect.objectContaining({ code: 'PROVIDER_CREDENTIAL_MISMATCH' }),
    );
    await expect(
      service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'FASTFLOW', providerTransactionId: '75148' },
        actorUserId,
      ),
    ).rejects.toThrow('Credencial ou ambiente ativo diverge');
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]).toMatchObject({ status: 'CREATED' });
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it('reconciles a Mercado Pago CREATED reservation in place with strict TEST identity proof', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.paymentIntents.push({
      id: 'intent-mp-unknown',
      receivableId: fake.receivable.id,
      paymentGroupId: null,
      provider: 'MERCADO_PAGO',
      providerEnvironment: 'TEST',
      providerCredentialId: '11111111-1111-4111-8111-111111111111',
      providerCredentialFingerprint: 'sha256:credential',
      providerAccountIdHash: 'sha256:account',
      providerApplicationId: null,
      providerExternalReference: 'pix-replace-mp-reservation',
      providerTransactionId: null,
      externalDepixId: null,
      status: 'CREATED',
      amount: fake.receivable.amount,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    fake.provider.getPixTransaction.mockResolvedValue(mercadoPagoReconciliationTransaction());
    const service = createFinanceService(fake);

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'MERCADO_PAGO',
      providerTransactionId: 'MP-ORDER-RECOVERY-1',
    });
    expect(preview.blockers).toEqual([]);
    expect(preview.adoptable).toBe(true);

    const reconciled = await service.reconcileReceivablePix(
      fake.receivable.id,
      { provider: 'MERCADO_PAGO', providerTransactionId: 'MP-ORDER-RECOVERY-1' },
      actorUserId,
    );

    expect(reconciled).toMatchObject({
      id: 'intent-mp-unknown',
      provider: 'MERCADO_PAGO',
      providerTransactionId: 'MP-ORDER-RECOVERY-1',
      status: 'WAITING_PAYMENT',
    });
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]).toMatchObject({ providerEnvironment: 'TEST' });
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it.each([
    ['environment', { environment: 'PRODUCTION' as const }],
    ['account', { providerAccountIdHash: 'sha256:other-account' }],
  ])('blocks Mercado Pago reconciliation on divergent %s identity', async (_label, overrides) => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.paymentIntents.push({
      id: 'intent-mp-divergent',
      receivableId: fake.receivable.id,
      paymentGroupId: null,
      provider: 'MERCADO_PAGO',
      providerEnvironment: 'TEST',
      providerCredentialId: '11111111-1111-4111-8111-111111111111',
      providerCredentialFingerprint: 'sha256:credential',
      providerAccountIdHash: 'sha256:account',
      providerApplicationId: null,
      providerExternalReference: 'pix-replace-mp-reservation',
      providerTransactionId: null,
      externalDepixId: null,
      status: 'CREATED',
      amount: fake.receivable.amount,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    fake.provider.getPixTransaction.mockResolvedValue(
      mercadoPagoReconciliationTransaction(overrides),
    );
    const service = createFinanceService(fake);

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'MERCADO_PAGO',
      providerTransactionId: 'MP-ORDER-RECOVERY-1',
    });

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(
      expect.objectContaining({ code: 'MERCADO_PAGO_IDENTITY_MISMATCH' }),
    );
    await expect(
      service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'MERCADO_PAGO', providerTransactionId: 'MP-ORDER-RECOVERY-1' },
        actorUserId,
      ),
    ).rejects.toThrow(ConflictException);
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]).toMatchObject({ status: 'CREATED' });
  });

  it.each([
    ['EXPIRED' as const, 'expired'],
    ['CANCELED' as const, 'canceled'],
    ['REFUNDED' as const, 'refunded'],
    ['FAILED' as const, 'failed'],
  ])(
    'confirms %s orphan PIX as historical intent without financial write-off',
    async (status, externalStatus) => {
      const fake = createFinancePrisma();
      fake.receivable.amount = new Prisma.Decimal('30.00');
      fake.provider.getPixTransaction.mockResolvedValue(
        reconciliationTransaction({ status, externalStatus, pixCopyPaste: null, qrCodeData: null }),
      );
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
      );

      const intent = await service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'FASTFLOW', providerTransactionId: '75148' },
        actorUserId,
      );

      expect(intent.status).toBe(status);
      expect(fake.paymentIntents).toHaveLength(1);
      expect(fake.receivable.status).toBe('PENDENTE');
      expect(fake.transactions).toHaveLength(0);
      expect(fake.provider.createPix).not.toHaveBeenCalled();
    },
  );

  it('blocks unknown provider status without local writes', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue(
      reconciliationTransaction({ externalStatus: 'mystery', status: 'WAITING_PAYMENT' }),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'FASTFLOW', providerTransactionId: '75148' },
        actorUserId,
      ),
    ).rejects.toThrow(ConflictException);
    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it.each(['PAGO', 'CANCELADO'] as const)(
    'blocks PIX reconciliation when receivable is %s',
    async (status) => {
      const fake = createFinancePrisma();
      fake.receivable.status = status;
      fake.receivable.amount = new Prisma.Decimal('30.00');
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
      );

      const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
      });

      expect(preview.adoptable).toBe(false);
      expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
      expect(fake.paymentIntents).toHaveLength(0);
    },
  );

  it('returns an existing same-transaction intent idempotently on confirm', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.paymentIntents.push({
      id: 'intent-existing',
      receivableId: fake.receivable.id,
      paymentGroupId: null,
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: 'qr-code-data',
      expiresAt: new Date('2026-09-24T01:00:00.000Z'),
      paidAt: null,
      lastSyncAt: new Date('2026-09-24T00:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
      createdAt: new Date('2026-09-24T00:00:00.000Z'),
      updatedAt: new Date('2026-09-24T00:00:00.000Z'),
    });
    fake.provider.getPixTransaction.mockResolvedValue(reconciliationTransaction());
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const intent = await service.reconcileReceivablePix(
      fake.receivable.id,
      { provider: 'FASTFLOW', providerTransactionId: '75148' },
      actorUserId,
    );

    expect(intent.id).toBe('intent-existing');
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
  });

  it('blocks reconciliation when another active intent exists for the receivable', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.paymentIntents.push({
      id: 'intent-active',
      receivableId: fake.receivable.id,
      paymentGroupId: null,
      provider: 'FASTFLOW',
      providerTransactionId: '11111',
      externalStatus: 'pending',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'WAITING_PAYMENT',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'pix-active',
      qrCodeData: null,
      expiresAt: new Date('2026-09-24T01:00:00.000Z'),
      paidAt: null,
      lastSyncAt: null,
      failureCode: null,
      failureMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const preview = await service.previewReceivablePixReconciliation(fake.receivable.id, {
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
    });

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(
      expect.objectContaining({ code: 'ACTIVE_INTENT_EXISTS' }),
    );
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
  });

  it('confirms paid orphan PIX through existing settlement idempotently', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue({
      provider: 'FASTFLOW',
      providerTransactionId: '75148',
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      amount: new Prisma.Decimal('30.00'),
      pixCopyPaste: 'pix-copy-paste',
      qrCodeData: null,
      expiresAt: null,
      paidAt: new Date('2026-09-24T01:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await service.reconcileReceivablePix(
      fake.receivable.id,
      { provider: 'FASTFLOW', providerTransactionId: '75148' },
      actorUserId,
    );
    await service.reconcileReceivablePix(
      fake.receivable.id,
      { provider: 'FASTFLOW', providerTransactionId: '75148' },
      actorUserId,
    );

    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]).toMatchObject({
      status: 'PAID',
      providerTransactionId: '75148',
    });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('blocks confirm when provider changes from preview pending to mismatched paid amount', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction
      .mockResolvedValueOnce({
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
        externalStatus: 'pending',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'WAITING_PAYMENT',
        amount: new Prisma.Decimal('30.00'),
        pixCopyPaste: 'pix-copy-paste',
        qrCodeData: null,
        expiresAt: null,
        paidAt: null,
        failureCode: null,
        failureMessage: null,
      })
      .mockResolvedValueOnce({
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
        externalStatus: 'paid',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'PAID',
        amount: new Prisma.Decimal('31.00'),
        pixCopyPaste: 'pix-copy-paste',
        qrCodeData: null,
        expiresAt: null,
        paidAt: new Date('2026-09-24T01:00:00.000Z'),
        failureCode: null,
        failureMessage: null,
      });
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.previewReceivablePixReconciliation(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
      }),
    ).resolves.toMatchObject({ adoptable: true });

    await expect(
      service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'FASTFLOW', providerTransactionId: '75148' },
        actorUserId,
      ),
    ).rejects.toThrow(ConflictException);
    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.transactions).toHaveLength(0);
  });

  it('reconsults provider on confirm and settles when preview pending becomes paid', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction
      .mockResolvedValueOnce(reconciliationTransaction())
      .mockResolvedValueOnce(
        reconciliationTransaction({
          externalStatus: 'paid',
          status: 'PAID',
          paidAt: new Date('2026-09-24T01:00:00.000Z'),
        }),
      );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.previewReceivablePixReconciliation(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
      }),
    ).resolves.toMatchObject({ adoptable: true, external: { status: 'WAITING_PAYMENT' } });

    const paid = await service.reconcileReceivablePix(
      fake.receivable.id,
      { provider: 'FASTFLOW', providerTransactionId: '75148' },
      actorUserId,
    );

    expect(paid.status).toBe('PAID');
    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it.each([
    ['not found', new NotFoundException('Transacao de pagamento nao encontrada no provider.')],
    ['timeout', new Error('Tempo limite da API de pagamentos excedido.')],
  ])('keeps confirm write-free when provider returns %s', async (_label, error) => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockRejectedValue(error);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'FASTFLOW', providerTransactionId: '75148' },
        actorUserId,
      ),
    ).rejects.toThrow();
    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.events).toHaveLength(0);
  });

  it('keeps preview write-free when provider times out', async () => {
    const fake = createFinancePrisma();
    fake.provider.getPixTransaction.mockRejectedValue(new Error('provider timeout'));
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await expect(
      service.previewReceivablePixReconciliation(fake.receivable.id, {
        provider: 'FASTFLOW',
        providerTransactionId: '75148',
      }),
    ).rejects.toThrow('provider timeout');
    expect(fake.paymentIntents).toHaveLength(0);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('keeps double pending reconciliation confirm to one PaymentIntent', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue(reconciliationTransaction());
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    await Promise.all([
      service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'FASTFLOW', providerTransactionId: '75148' },
        actorUserId,
      ),
      service.reconcileReceivablePix(
        fake.receivable.id,
        { provider: 'FASTFLOW', providerTransactionId: '75148' },
        actorUserId,
      ),
    ]);

    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it('syncs a reconciled pending PIX to paid through existing settlement', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue(reconciliationTransaction());
    fake.provider.getPixStatus.mockResolvedValue(
      reconciliationTransaction({
        externalStatus: 'paid',
        status: 'PAID',
        paidAt: new Date('2026-09-24T01:00:00.000Z'),
      }),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );

    const intent = await service.reconcileReceivablePix(
      fake.receivable.id,
      { provider: 'FASTFLOW', providerTransactionId: '75148' },
      actorUserId,
    );
    await service.syncPaymentIntent(intent.id, actorUserId);
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]!.status).toBe('PAID');
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('processes webhook after pending reconciliation and keeps sync replay idempotent', async () => {
    const fake = createFinancePrisma();
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.provider.getPixTransaction.mockResolvedValue(reconciliationTransaction());
    fake.provider.getPixStatus.mockResolvedValue(
      reconciliationTransaction({
        externalStatus: 'paid',
        status: 'PAID',
        paidAt: new Date('2026-09-24T01:00:00.000Z'),
      }),
    );
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );

    const intent = await service.reconcileReceivablePix(
      fake.receivable.id,
      { provider: 'FASTFLOW', providerTransactionId: '75148' },
      actorUserId,
    );
    const rawPayload = JSON.stringify({
      event: 'transaction.paid',
      id: '75148',
      status: 'paid',
      payment_provider: 'fastflow',
    });

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.paymentIntents).toHaveLength(1);
    expect(fake.paymentIntents[0]!.status).toBe('PAID');
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('keeps repeated paid sync idempotent', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      status: 'PAID',
      paidAt: new Date('2026-10-10T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.transactions).toHaveLength(1);
    expect(
      fake.events.filter(
        (event) =>
          event.type === 'PAYMENT_REGISTERED' &&
          typeof event.metadata === 'object' &&
          event.metadata !== null &&
          'paymentIntentId' in event.metadata &&
          event.metadata.paymentIntentId === intent.id,
      ),
    ).toHaveLength(1);
  });

  it('settles paid initial activation PIX with activation category on retry and replay', async () => {
    const fake = createFinancePrisma();
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.description = 'Cobranca inicial de ativacao - Mensal';
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.receivable.dueDate = parseBusinessDate('2026-09-23');
    fake.clientReference.status = 'PENDENTE_PAGAMENTO';
    fake.clientReference.dueDate = parseBusinessDate('2026-09-23');
    fake.clientReference.billingAnchorDay = 23;
    const { referrals } = createReferralQualificationDouble();
    const { cycle, nextReceivables } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
      cycle as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-09-24T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({ status: 'PAID' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-09-24'));
    expect(fake.transactions).toHaveLength(1);
    expect(fake.transactions[0]).toMatchObject({
      type: 'ENTRADA',
      origin: 'RECEIVABLE_PAYMENT',
      categoryId: fake.activationCategory.id,
      clientId: fake.client.id,
      receivableId: fake.receivable.id,
      description: 'Recebimento PIX: Cobranca inicial de ativacao - Mensal',
      amount: new Prisma.Decimal('30.00'),
      transactionDate: parseBusinessDate('2026-09-24'),
    });
    expect(fake.tx.messageDispatch.updateMany).toHaveBeenCalledTimes(1);
    expect(fake.tx.messageDispatch.updateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [
          { receivableId: fake.receivable.id },
          { items: { some: { receivableId: fake.receivable.id } } },
        ],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'RECEIVABLE_PAID',
        errorMessage: 'Cobranca futura cancelada porque a conta a receber foi paga.',
        nextAttemptAt: null,
      },
    });
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
    expect(nextReceivables).toHaveLength(1);
    expect(nextReceivables[0]).toMatchObject({
      clientReferenceId: fake.clientReference.id,
      purpose: 'RENEWAL',
      status: 'PENDENTE',
      dueDate: parseBusinessDate('2026-10-23'),
    });
  });

  it.each(['Ativação', 'ATIVAÇÃO', 'ativação'])(
    'settles initial activation PIX with case-insensitive category name %s',
    async (categoryName) => {
      const fake = createFinancePrisma();
      fake.activationCategory.name = categoryName;
      fake.receivable.purpose = 'INITIAL_ACTIVATION';
      fake.receivable.renewalId = null;
      fake.receivable.description = 'Cobranca inicial de ativacao - Mensal';
      fake.receivable.amount = new Prisma.Decimal('30.00');
      const { referrals } = createReferralQualificationDouble();
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        {} as never,
        fake.config as never,
        referrals as never,
      );
      const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
      fake.provider.getPixStatus.mockResolvedValue({
        provider: 'MOCK',
        providerTransactionId: intent.providerTransactionId,
        externalStatus: 'paid',
        externalDepixId: null,
        blockchainTxId: null,
        status: 'PAID',
        paidAt: new Date('2026-09-24T15:00:00.000Z'),
        failureCode: null,
        failureMessage: null,
      });

      await service.syncPaymentIntent(intent.id, actorUserId);

      expect(fake.receivable.status).toBe('PAGO');
      expect(fake.transactions).toHaveLength(1);
      expect(fake.transactions[0]).toMatchObject({ categoryId: fake.activationCategory.id });
    },
  );

  it('settles paid initial activation PIX from webhook with activation category', async () => {
    const fake = createFinancePrisma();
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.description = 'Cobranca inicial de ativacao - Mensal';
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.receivable.dueDate = parseBusinessDate('2026-09-23');
    fake.clientReference.status = 'PENDENTE_PAGAMENTO';
    fake.clientReference.dueDate = parseBusinessDate('2026-09-23');
    fake.clientReference.billingAnchorDay = 23;
    const { referrals } = createReferralQualificationDouble();
    const { cycle } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
      referrals as never,
      cycle as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = '75148';
    const rawPayload = JSON.stringify({
      transaction_id: '75148',
      status: 'paid',
      payment_provider: 'fastflow',
    });

    const result = await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );

    expect(result).toMatchObject({ id: intent.id, status: 'PAID' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.transactions[0]).toMatchObject({ categoryId: fake.activationCategory.id });
    expect(fake.tx.messageDispatch.updateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [
          { receivableId: fake.receivable.id },
          { items: { some: { receivableId: fake.receivable.id } } },
        ],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'RECEIVABLE_PAID',
        errorMessage: 'Cobranca futura cancelada porque a conta a receber foi paga.',
        nextAttemptAt: null,
      },
    });
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
  });

  it('settles a superseded paid initial activation PIX with one activation transaction', async () => {
    const fake = createFinancePrisma();
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.description = 'Cobranca inicial de ativacao - Mensal';
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.receivable.dueDate = parseBusinessDate('2026-09-23');
    fake.clientReference.status = 'PENDENTE_PAGAMENTO';
    fake.clientReference.dueDate = parseBusinessDate('2026-09-23');
    fake.clientReference.billingAnchorDay = 23;
    const { referrals } = createReferralQualificationDouble();
    const { cycle } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
      cycle as never,
    );
    const oldIntent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    await service.replaceReceivablePix(
      fake.receivable.id,
      {
        provider: oldIntent.provider,
        expectedCurrentIntentId: oldIntent.id,
        idempotencyKey: `pix-replace:${oldIntent.id}`,
      },
      actorUserId,
    );
    fake.provider.getPixStatus.mockResolvedValue({
      provider: oldIntent.provider,
      providerTransactionId: oldIntent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-09-24T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(oldIntent.id, actorUserId);
    await service.syncPaymentIntent(oldIntent.id, actorUserId);

    expect(fake.paymentIntents[0]).toMatchObject({ id: oldIntent.id, status: 'PAID' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.transactions[0]).toMatchObject({ categoryId: fake.activationCategory.id });
    expect(fake.tx.messageDispatch.updateMany).toHaveBeenCalledTimes(1);
    expect(fake.tx.messageDispatch.updateMany).toHaveBeenCalledWith({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [
          { receivableId: fake.receivable.id },
          { items: { some: { receivableId: fake.receivable.id } } },
        ],
      },
      data: {
        status: 'CANCELED',
        errorCode: 'RECEIVABLE_PAID',
        errorMessage: 'Cobranca futura cancelada porque a conta a receber foi paga.',
        nextAttemptAt: null,
      },
    });
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
  });

  it('keeps paid initial activation PIX local state atomic when activation category is missing', async () => {
    const fake = createFinancePrisma();
    fake.activationCategory.name = 'Serviço avulso';
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.description = 'Cobranca inicial de ativacao - Mensal';
    fake.receivable.amount = new Prisma.Decimal('30.00');
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-09-24T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await expect(service.syncPaymentIntent(intent.id, actorUserId)).rejects.toThrow(
      'Categoria Ativação ativa nao encontrada.',
    );

    expect(fake.paymentIntents[0]).toMatchObject({ status: 'WAITING_PAYMENT', paidAt: null });
    expect(fake.receivable).toMatchObject({ status: 'PENDENTE', paidAt: null });
    expect(fake.transactions).toHaveLength(0);
  });

  it('does not settle paid initial activation PIX with inactive activation category', async () => {
    const fake = createFinancePrisma();
    fake.activationCategory.active = false;
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.description = 'Cobranca inicial de ativacao - Mensal';
    fake.receivable.amount = new Prisma.Decimal('30.00');
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-09-24T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await expect(service.syncPaymentIntent(intent.id, actorUserId)).rejects.toThrow(
      'Categoria Ativação ativa nao encontrada.',
    );

    expect(fake.paymentIntents[0]).toMatchObject({ status: 'WAITING_PAYMENT', paidAt: null });
    expect(fake.receivable).toMatchObject({ status: 'PENDENTE', paidAt: null });
    expect(fake.transactions).toHaveLength(0);
  });

  it('activates once from paid PIX replay and keeps the cycle based on the initial due date', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.status = 'PENDENTE_PAGAMENTO';
    fake.clientReference.dueDate = parseBusinessDate('2026-01-31');
    fake.clientReference.billingAnchorDay = 31;
    fake.receivable.purpose = 'INITIAL_ACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.dueDate = parseBusinessDate('2026-01-31');
    const { referrals } = createReferralQualificationDouble();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      referrals as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      status: 'PAID',
      paidAt: parseBusinessDate('2026-02-05'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.clientReference.status).toBe('ATIVO');
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-02-28'));
    expect(fake.clientReference.billingAnchorDay).toBe(31);
    expect(fake.transactions).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'STATUS_CHANGED')).toHaveLength(1);
  });

  it('keeps concurrent paid sync to one financial write-off', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'MOCK',
      providerTransactionId: intent.providerTransactionId,
      status: 'PAID',
      paidAt: new Date('2026-10-10T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await Promise.all([
      service.syncPaymentIntent(intent.id, actorUserId),
      service.syncPaymentIntent(intent.id, actorUserId),
    ]);

    expect(fake.transactions).toHaveLength(1);
  });

  it('processes a valid paid webhook once with HMAC over raw body', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-123';
    const rawPayload = JSON.stringify({
      transaction_id: 22116,
      status: 'paid',
      amount: 29.99,
      net_amount: 28.99,
      payment_provider: 'fastflow',
      end_to_end_id: 'E0000020820260819035839016774525',
      payer_name: 'Cliente Teste',
      payer_phone: null,
      created_at: '2026-08-19 00:58:19',
      updated_at: '2026-08-19 00:59:01',
      paid_at: '2026-08-19 00:59:01',
    });
    fake.paymentIntents.at(0)!.providerTransactionId = '22116';

    const result = await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );

    expect(result).toMatchObject({ id: intent.id, status: 'PAID', externalStatus: 'paid' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookEvents).toHaveLength(1);
    expect(fake.webhookEvents.at(0)).toMatchObject({
      eventKey: 'transaction.paid',
      providerTransactionId: '22116',
      status: 'paid',
    });
  });

  it('rejects an invalid Mercado Pago signature before consulting the Orders API', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    const service = createFinanceService(fake);
    const payload = {
      action: 'order.processed',
      type: 'order',
      live_mode: false,
      data: { id: 'mp-order-1' },
    };

    await expect(
      service.processPaymentWebhook('MERCADO_PAGO', 'ts=1742505638683,v1=00', undefined, payload, {
        requestId: 'mp-request-1',
        dataId: 'mp-order-1',
        topic: 'order',
      }),
    ).rejects.toThrow('Assinatura do webhook Mercado Pago invalida.');
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
    expect(fake.transactions).toHaveLength(0);
  });

  it.each([
    ['missing', 'v1=00'],
    ['malformed', createMercadoPagoWebhookSignature('mp-order-1', 'mp-request-1', 'abc')],
    [
      'expired',
      createMercadoPagoWebhookSignature(
        'mp-order-1',
        'mp-request-1',
        String(Date.now() - 86_400_001),
      ),
    ],
    [
      'future',
      createMercadoPagoWebhookSignature('mp-order-1', 'mp-request-1', String(Date.now() + 600_001)),
    ],
  ])('rejects a %s Mercado Pago timestamp before reservation or GET', async (_label, signature) => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    const service = createFinanceService(fake);

    await expect(
      service.processPaymentWebhook(
        'MERCADO_PAGO',
        signature,
        undefined,
        {
          action: 'order.processed',
          type: 'order',
          live_mode: false,
          data: { id: 'mp-order-1' },
        },
        { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
      ),
    ).rejects.toThrow();
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
    expect(fake.webhookDeliveries).toHaveLength(0);
  });

  it.each([
    ['milliseconds inside max age', String(Date.now() - 80_000_000)],
    ['seconds with clock tolerance', String(Math.floor(Date.now() / 1_000))],
  ])('accepts a legitimate Mercado Pago timestamp in %s', async (_label, timestamp) => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockResolvedValue(mercadoPagoTransaction());
    const service = createFinanceService(fake);

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1', 'mp-request-1', timestamp),
      undefined,
      {
        action: 'order.processed',
        type: 'order',
        live_mode: false,
        data: { id: 'mp-order-1' },
      },
      { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
    );

    expect(fake.provider.getPixTransaction).toHaveBeenCalledTimes(1);
    expect(fake.webhookDeliveries).toHaveLength(1);
  });

  it('rejects a Mercado Pago webhook whose body order differs from the signed query', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    const service = createFinanceService(fake);

    await expect(
      service.processPaymentWebhook(
        'MERCADO_PAGO',
        createMercadoPagoWebhookSignature('mp-order-1'),
        undefined,
        {
          action: 'order.processed',
          type: 'order',
          live_mode: false,
          data: { id: 'different-order' },
        },
        { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
      ),
    ).rejects.toThrow('Payload de webhook Mercado Pago invalido.');
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
  });

  it('keeps local state unchanged when the authenticated Mercado Pago order does not exist', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockRejectedValue(
      new NotFoundException('Order Mercado Pago nao encontrada.'),
    );
    const service = createFinanceService(fake);

    await expect(
      service.processPaymentWebhook(
        'MERCADO_PAGO',
        createMercadoPagoWebhookSignature('mp-order-1'),
        undefined,
        {
          action: 'order.processed',
          type: 'order',
          live_mode: false,
          data: { id: 'mp-order-1' },
        },
        { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
      ),
    ).rejects.toThrow('Order Mercado Pago nao encontrada.');
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);
  });

  it('rejects Mercado Pago grouped intents before consulting the provider', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake, { paymentGroupId: 'group-1', receivableId: null });
    const service = createFinanceService(fake);

    await expect(
      service.processPaymentWebhook(
        'MERCADO_PAGO',
        createMercadoPagoWebhookSignature('mp-order-1'),
        undefined,
        {
          action: 'order.processed',
          type: 'order',
          live_mode: false,
          data: { id: 'mp-order-1' },
        },
        { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
      ),
    ).rejects.toThrow('Mercado Pago agrupado nao esta habilitado nesta fase.');
    expect(fake.provider.getPixTransaction).not.toHaveBeenCalled();
  });

  it('keeps a confirmed Mercado Pago webhook idempotent and settles only once', async () => {
    const fake = createFinancePrisma();
    const intent = seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockResolvedValue(mercadoPagoTransaction());
    const service = createFinanceService(fake);
    const payload = {
      action: 'order.processed',
      type: 'order',
      live_mode: false,
      data: { id: 'mp-order-1', status: 'processed' },
    };
    const metadata = { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' };
    const signature = createMercadoPagoWebhookSignature('mp-order-1');

    await service.processPaymentWebhook('MERCADO_PAGO', signature, undefined, payload, metadata);
    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1', 'mp-request-1', String(Date.now() + 1_000)),
      undefined,
      payload,
      metadata,
    );

    expect(intent.status).toBe('PAID');
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookEvents).toHaveLength(1);
    expect(fake.webhookEvents.at(0)).toMatchObject({
      provider: 'MERCADO_PAGO',
      providerTransactionId: 'mp-order-1',
      eventKey: 'mercado-pago:order.processed',
    });
    expect(fake.provider.getPixTransaction).toHaveBeenCalledTimes(1);
    expect(fake.webhookDeliveries).toHaveLength(1);
    expect(fake.webhookDeliveries[0]).toMatchObject({
      status: 'COMPLETED',
      attemptCount: 1,
      accountIdHash: 'sha256:account',
      environment: 'TEST',
      requestId: 'mp-request-1',
      resourceId: 'mp-order-1',
    });
  });

  it('allows only one GET when identical Mercado Pago webhooks race', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    let releaseProvider!: (transaction: ReturnType<typeof mercadoPagoTransaction>) => void;
    fake.provider.getPixTransaction.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseProvider = resolve;
        }),
    );
    const service = createFinanceService(fake);
    const payload = {
      action: 'order.processed',
      type: 'order',
      live_mode: false,
      data: { id: 'mp-order-1' },
    };
    const metadata = { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' };
    const signature = createMercadoPagoWebhookSignature('mp-order-1');

    const first = service.processPaymentWebhook(
      'MERCADO_PAGO',
      signature,
      undefined,
      payload,
      metadata,
    );
    await vi.waitFor(() => expect(fake.provider.getPixTransaction).toHaveBeenCalledTimes(1));
    const duplicate = service.processPaymentWebhook(
      'MERCADO_PAGO',
      signature,
      undefined,
      payload,
      metadata,
    );

    await expect(duplicate).rejects.toThrow('ja esta em processamento');
    releaseProvider(mercadoPagoTransaction());
    await expect(first).resolves.toMatchObject({ status: 'PAID' });
    expect(fake.provider.getPixTransaction).toHaveBeenCalledTimes(1);
    expect(fake.transactions).toHaveLength(1);
  });

  it('retries a failed Mercado Pago GET with the same authenticated delivery', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction
      .mockRejectedValueOnce(new Error('transient provider timeout'))
      .mockResolvedValueOnce(mercadoPagoTransaction());
    const service = createFinanceService(fake);
    const payload = {
      action: 'order.processed',
      type: 'order',
      live_mode: false,
      data: { id: 'mp-order-1' },
    };
    const metadata = { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' };
    const signature = createMercadoPagoWebhookSignature('mp-order-1');

    await expect(
      service.processPaymentWebhook('MERCADO_PAGO', signature, undefined, payload, metadata),
    ).rejects.toThrow('transient provider timeout');
    expect(fake.webhookDeliveries[0]).toMatchObject({
      status: 'FAILED',
      attemptCount: 1,
      lastErrorCode: 'Error',
    });

    await expect(
      service.processPaymentWebhook('MERCADO_PAGO', signature, undefined, payload, metadata),
    ).resolves.toMatchObject({ status: 'PAID' });
    expect(fake.provider.getPixTransaction).toHaveBeenCalledTimes(2);
    expect(fake.webhookDeliveries[0]).toMatchObject({ status: 'COMPLETED', attemptCount: 2 });
    expect(fake.transactions).toHaveLength(1);
  });

  it('recovers an interrupted Mercado Pago delivery after its lease expires', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    fake.webhookDeliveries.push({
      id: 'webhook-delivery-interrupted',
      provider: 'MERCADO_PAGO',
      environment: 'TEST',
      accountIdHash: 'sha256:account',
      requestId: 'mp-request-1',
      resourceId: 'mp-order-1',
      signatureTimestamp: BigInt(Date.now()),
      signatureDigest: 'sha256:interrupted',
      status: 'PROCESSING',
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() - 1),
      lastErrorCode: null,
      lastErrorAt: null,
      completedAt: null,
      paymentIntentId: 'mp-intent-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    fake.provider.getPixTransaction.mockResolvedValue(mercadoPagoTransaction());
    const service = createFinanceService(fake);

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1'),
      undefined,
      {
        action: 'order.processed',
        type: 'order',
        live_mode: false,
        data: { id: 'mp-order-1' },
      },
      { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
    );

    expect(fake.provider.getPixTransaction).toHaveBeenCalledTimes(1);
    expect(fake.webhookDeliveries[0]).toMatchObject({ status: 'COMPLETED', attemptCount: 2 });
    expect(fake.transactions).toHaveLength(1);
  });

  it('recovers safely when persisting webhook completion fails after settlement', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockResolvedValue(mercadoPagoTransaction());
    const updateMany = fake.prisma.paymentWebhookDelivery.updateMany;
    let failCompletion = true;
    fake.prisma.paymentWebhookDelivery.updateMany = vi.fn(
      async (args: Parameters<typeof updateMany>[0]) => {
        if (args.data.status === 'COMPLETED' && failCompletion) {
          failCompletion = false;
          throw new Error('webhook delivery database unavailable');
        }
        return updateMany(args);
      },
    );
    const service = createFinanceService(fake);
    const payload = {
      action: 'order.processed',
      type: 'order',
      live_mode: false,
      data: { id: 'mp-order-1' },
    };
    const metadata = { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' };
    const signature = createMercadoPagoWebhookSignature('mp-order-1');

    await expect(
      service.processPaymentWebhook('MERCADO_PAGO', signature, undefined, payload, metadata),
    ).rejects.toThrow('webhook delivery database unavailable');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookDeliveries[0]).toMatchObject({ status: 'FAILED', attemptCount: 1 });

    await service.processPaymentWebhook('MERCADO_PAGO', signature, undefined, payload, metadata);
    expect(fake.provider.getPixTransaction).toHaveBeenCalledTimes(2);
    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookDeliveries[0]).toMatchObject({ status: 'COMPLETED', attemptCount: 2 });
  });

  it('uses the authenticated order state instead of stale Mercado Pago webhook actions', async () => {
    const fake = createFinancePrisma();
    const intent = seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockResolvedValue(mercadoPagoTransaction());
    const service = createFinanceService(fake);
    const signature = createMercadoPagoWebhookSignature('mp-order-1');
    const metadata = { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' };

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      signature,
      undefined,
      { action: 'order.failed', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      metadata,
    );

    expect(intent.status).toBe('PAID');
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('does not regress a paid Mercado Pago intent when a delayed snapshot is pending', async () => {
    const fake = createFinancePrisma();
    const intent = seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction
      .mockResolvedValueOnce(mercadoPagoTransaction())
      .mockResolvedValueOnce(
        mercadoPagoTransaction({
          status: 'WAITING_PAYMENT',
          externalStatus: 'action_required/waiting_transfer',
          paidAt: null,
        }),
      );
    const service = createFinanceService(fake);
    const signature = createMercadoPagoWebhookSignature('mp-order-1');
    const metadata = { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' };

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      signature,
      undefined,
      { action: 'order.processed', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      metadata,
    );
    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1', 'mp-request-2'),
      undefined,
      { action: 'order.failed', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      { ...metadata, requestId: 'mp-request-2' },
    );

    expect(intent.status).toBe('PAID');
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.provider.getPixTransaction).toHaveBeenCalledTimes(2);
    expect(fake.webhookDeliveries).toHaveLength(2);
  });

  it('records a confirmed refund without duplicating or reversing the existing settlement', async () => {
    const fake = createFinancePrisma();
    const intent = seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction
      .mockResolvedValueOnce(mercadoPagoTransaction())
      .mockResolvedValueOnce(
        mercadoPagoTransaction({
          status: 'REFUNDED',
          externalStatus: 'refunded/refunded',
          paidAt: null,
        }),
      );
    const service = createFinanceService(fake);
    const signature = createMercadoPagoWebhookSignature('mp-order-1');
    const metadata = { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' };

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      signature,
      undefined,
      { action: 'order.processed', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      metadata,
    );
    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1', 'mp-request-2'),
      undefined,
      { action: 'order.refunded', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      { ...metadata, requestId: 'mp-request-2' },
    );

    expect(intent.status).toBe('REFUNDED');
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it.each([
    ['payment id', mercadoPagoTransaction({ externalDepixId: 'wrong-payment' })],
    ['amount', mercadoPagoTransaction({ amount: new Prisma.Decimal('49.99') })],
    ['order total', mercadoPagoTransaction({ orderTotalAmount: new Prisma.Decimal('49.99') })],
    ['paid total', mercadoPagoTransaction({ orderTotalPaidAmount: new Prisma.Decimal('49.99') })],
    ['missing paid total', mercadoPagoTransaction({ orderTotalPaidAmount: null })],
    ['currency', mercadoPagoTransaction({ currency: 'USD' })],
    ['country', mercadoPagoTransaction({ countryCode: 'USA' })],
    ['missing country', mercadoPagoTransaction({ countryCode: null })],
    ['provider', mercadoPagoTransaction({ provider: 'FASTFLOW' })],
    ['external reference', mercadoPagoTransaction({ externalReference: 'wrong-reference' })],
    ['environment', mercadoPagoTransaction({ environment: 'PRODUCTION' })],
    ['live mode', mercadoPagoTransaction({ liveMode: true })],
    ['missing credential proof', mercadoPagoTransaction({ providerCredentialId: null })],
    [
      'credential changed after creation',
      mercadoPagoTransaction({
        providerCredentialId: '22222222-2222-4222-8222-222222222222',
      }),
    ],
    [
      'credential fingerprint',
      mercadoPagoTransaction({ providerCredentialFingerprint: 'sha256:changed' }),
    ],
    ['seller identity', mercadoPagoTransaction({ providerAccountIdHash: 'sha256:other-account' })],
    ['application', mercadoPagoTransaction({ providerApplicationId: 'other-application' })],
    [
      'expired environment proof',
      mercadoPagoTransaction({ environmentProofExpiresAt: new Date(Date.now() - 1) }),
    ],
    ['payment count', mercadoPagoTransaction({ paymentCount: 2 })],
    ['payment method', mercadoPagoTransaction({ paymentMethodId: 'visa' })],
    ['payment status', mercadoPagoTransaction({ paymentStatus: 'action_required' })],
  ])('rejects Mercado Pago %s divergence without settling', async (_label, transaction) => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockResolvedValue(transaction);
    const service = createFinanceService(fake);

    await expect(
      service.processPaymentWebhook(
        'MERCADO_PAGO',
        createMercadoPagoWebhookSignature('mp-order-1'),
        undefined,
        {
          action: 'order.processed',
          type: 'order',
          live_mode: false,
          data: { id: 'mp-order-1' },
        },
        { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
      ),
    ).rejects.toThrow();
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);
  });

  it('accepts missing live_mode only with a valid TEST credential proof and canonical paid state', async () => {
    const fake = createFinancePrisma();
    const intent = seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockResolvedValue(mercadoPagoTransaction({ liveMode: null }));
    const service = createFinanceService(fake);

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1'),
      undefined,
      {
        action: 'order.processed',
        type: 'order',
        data: { id: 'mp-order-1' },
      },
      { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
    );

    expect(intent.status).toBe('PAID');
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('keeps Mercado Pago PRODUCTION liquidation blocked without a separate environment proof', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake, { providerEnvironment: 'PRODUCTION' });
    fake.config.get.mockImplementation((key: string) =>
      key === 'MERCADO_PAGO_ENVIRONMENT' ? 'PRODUCTION' : undefined,
    );
    fake.provider.getPixTransaction.mockResolvedValue(
      mercadoPagoTransaction({ environment: 'PRODUCTION', liveMode: true }),
    );
    const service = createFinanceService(fake);

    await expect(
      service.processPaymentWebhook(
        'MERCADO_PAGO',
        createMercadoPagoWebhookSignature('mp-order-1'),
        undefined,
        {
          action: 'order.processed',
          type: 'order',
          live_mode: true,
          data: { id: 'mp-order-1' },
        },
        { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
      ),
    ).rejects.toThrow('PRODUCTION bloqueada');
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it.each([
    ['pending', 'WAITING_PAYMENT' as const, 'action_required/waiting_transfer'],
    ['expired', 'EXPIRED' as const, 'canceled/expired'],
    ['canceled', 'CANCELED' as const, 'canceled/canceled'],
    ['rejected', 'FAILED' as const, 'failed/rejected'],
    ['refunded', 'REFUNDED' as const, 'refunded/refunded'],
  ])('does not settle a valid Mercado Pago %s order', async (_label, status, externalStatus) => {
    const fake = createFinancePrisma();
    const intent = seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockResolvedValue(
      mercadoPagoTransaction({ status, externalStatus, paidAt: null }),
    );
    const service = createFinanceService(fake);

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1'),
      undefined,
      { action: 'order.failed', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
    );

    expect(intent.status).toBe(status);
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('advances renewal only after an authenticated Mercado Pago paid snapshot', async () => {
    const fake = createFinancePrisma();
    fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
    fake.clientReference.billingAnchorDay = 14;
    fake.receivable.dueDate = parseBusinessDate('2026-09-14');
    seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction
      .mockResolvedValueOnce(
        mercadoPagoTransaction({
          status: 'WAITING_PAYMENT',
          externalStatus: 'action_required/waiting_transfer',
          paidAt: null,
        }),
      )
      .mockResolvedValueOnce(mercadoPagoTransaction());
    const { cycle } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1'),
      undefined,
      { action: 'order.created', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
    );
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-09-14'));
    expect(cycle.ensureCurrentCycleReceivable).not.toHaveBeenCalled();

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1', 'mp-request-2'),
      undefined,
      { action: 'order.processed', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      { requestId: 'mp-request-2', dataId: 'mp-order-1', topic: 'order' },
    );
    expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-11-10'));
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
  });

  it('reactivates a reference only after an authenticated Mercado Pago paid snapshot', async () => {
    const fake = createFinancePrisma();
    fake.client.status = 'CANCELADO';
    fake.clientReference.status = 'CANCELADO';
    fake.receivable.purpose = 'REACTIVATION';
    fake.receivable.renewalId = null;
    fake.receivable.amount = new Prisma.Decimal('30.00');
    fake.receivable.dueDate = parseBusinessDate('2026-09-30');
    fake.reactivation.planId = fake.plan.id;
    fake.reactivation.recurringValue = new Prisma.Decimal('30.00');
    fake.reactivation.activationDate = parseBusinessDate('2026-09-30');
    fake.reactivation.billingAnchorDay = 30;
    seedMercadoPagoIntent(fake, { amount: new Prisma.Decimal('30.00') });
    const pending = mercadoPagoTransaction({
      status: 'WAITING_PAYMENT',
      externalStatus: 'action_required/waiting_transfer',
      amount: new Prisma.Decimal('30.00'),
      orderTotalAmount: new Prisma.Decimal('30.00'),
      paidAt: null,
    });
    const paid = mercadoPagoTransaction({
      amount: new Prisma.Decimal('30.00'),
      orderTotalAmount: new Prisma.Decimal('30.00'),
    });
    fake.provider.getPixTransaction.mockResolvedValueOnce(pending).mockResolvedValueOnce(paid);
    const cycle = {
      ensureCurrentCycleReceivable: vi.fn().mockResolvedValue({ action: 'created' }),
    };
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
      undefined,
      cycle as never,
    );

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1'),
      undefined,
      { action: 'order.created', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
    );
    expect(fake.clientReference.status).toBe('CANCELADO');
    expect(fake.reactivation.status).toBe('PENDING');

    await service.processPaymentWebhook(
      'MERCADO_PAGO',
      createMercadoPagoWebhookSignature('mp-order-1', 'mp-request-2'),
      undefined,
      { action: 'order.processed', type: 'order', live_mode: false, data: { id: 'mp-order-1' } },
      { requestId: 'mp-request-2', dataId: 'mp-order-1', topic: 'order' },
    );
    expect(fake.clientReference.status).toBe('ATIVO');
    expect(fake.reactivation.status).toBe('PAID');
    expect(cycle.ensureCurrentCycleReceivable).toHaveBeenCalledTimes(1);
  });

  it('settles once when Mercado Pago webhook and manual sync race', async () => {
    const fake = createFinancePrisma();
    seedMercadoPagoIntent(fake);
    fake.provider.getPixTransaction.mockResolvedValue(mercadoPagoTransaction());
    const service = createFinanceService(fake);

    await Promise.all([
      service.processPaymentWebhook(
        'MERCADO_PAGO',
        createMercadoPagoWebhookSignature('mp-order-1'),
        undefined,
        {
          action: 'order.processed',
          type: 'order',
          live_mode: false,
          data: { id: 'mp-order-1' },
        },
        { requestId: 'mp-request-1', dataId: 'mp-order-1', topic: 'order' },
      ),
      service.syncPaymentIntent('mp-intent-1', actorUserId),
    ]);

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'PAYMENT_REGISTERED')).toHaveLength(1);
  });

  it('accepts FastPIX HMAC with FastPIX secret and rejects the FastFlow secret', async () => {
    const fake = createFinancePrisma();
    fake.credentials.resolveWebhookAccess.mockImplementation((provider: string) =>
      Promise.resolve({
        secret: provider === 'FASTPIX' ? 'fastpix-secret' : 'fastflow-secret',
        access: {
          provider,
          token: 'not-a-real-token',
          credentialId: '11111111-1111-4111-8111-111111111111',
          environment: 'PRODUCTION',
          credentialFingerprint: 'sha256:credential',
          accountIdHash: 'sha256:account',
          proofExpiresAt: null,
        },
      }),
    );
    const service = createFinanceService(fake);
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    Object.assign(fake.paymentIntents.at(0)!, {
      provider: 'FASTPIX',
      providerTransactionId: 'fastpix-tx-1',
    });
    const rawPayload = JSON.stringify({
      event: 'transaction.paid',
      transaction_id: 'fastpix-tx-1',
      status: 'paid',
      payment_provider: 'fastpix',
    });

    await expect(
      service.processPaymentWebhook(
        'FASTPIX',
        createWebhookSignature(rawPayload, 'fastflow-secret'),
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      ),
    ).rejects.toThrow('Assinatura do webhook de pagamento invalida.');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);

    const result = await service.processPaymentWebhook(
      'FASTPIX',
      createWebhookSignature(rawPayload, 'fastpix-secret'),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );

    expect(result).toMatchObject({ id: intent.id, provider: 'FASTPIX', status: 'PAID' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookEvents).toHaveLength(1);
  });

  it('uses the webhook paid instant as Sao Paulo business date for late FastFlow renewal', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-17T15:00:00.000Z'));
    try {
      const fake = createFinancePrisma();
      fake.clientReference.dueDate = parseBusinessDate('2026-09-14');
      fake.clientReference.billingAnchorDay = 14;
      fake.receivable.dueDate = parseBusinessDate('2026-09-14');
      const { cycle, nextReceivables } = createCycleRecorder(fake);
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        fake.credentials as never,
        fake.config as never,
        undefined,
        cycle as never,
      );
      const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
      fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
      fake.paymentIntents.at(0)!.providerTransactionId = 'tx-late-fastflow';
      const rawPayload = JSON.stringify({ transaction_id: 'tx-late-fastflow', status: 'paid' });

      await service.processPaymentWebhook(
        'FASTFLOW',
        createWebhookSignature(rawPayload),
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      );

      expect(intent.id).toBe('intent-1');
      expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-09-17'));
      expect(fake.clientReference.dueDate).toEqual(parseBusinessDate('2026-10-17'));
      expect(fake.clientReference.billingAnchorDay).toBe(17);
      expect(nextReceivables[0]).toMatchObject({
        dueDate: parseBusinessDate('2026-10-17'),
        status: 'PENDENTE',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects payment webhooks with an invalid signature', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-123';
    const rawPayload = JSON.stringify({ transaction_id: 'tx-123', status: 'paid' });

    await expect(
      service.processPaymentWebhook(
        'FASTFLOW',
        createWebhookSignature(`${rawPayload}changed`),
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      ),
    ).rejects.toThrow('Assinatura do webhook de pagamento invalida.');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);
  });

  it('validates signatures against the received raw body bytes, not a re-stringified payload', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-raw-body';
    const parsedPayload = { transaction_id: 'tx-raw-body', status: 'paid' };
    const compactRaw = JSON.stringify(parsedPayload);
    const spacedRaw = JSON.stringify(parsedPayload, null, 2);

    await expect(
      service.processPaymentWebhook(
        'FASTFLOW',
        createWebhookSignature(spacedRaw),
        Buffer.from(compactRaw),
        parsedPayload,
      ),
    ).rejects.toThrow('Assinatura do webhook de pagamento invalida.');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(compactRaw),
      Buffer.from(compactRaw),
      parsedPayload,
    );

    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookEvents).toHaveLength(1);
  });

  it('rejects invalid signatures with incompatible buffer sizes as a controlled error', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-short-signature';
    const rawPayload = JSON.stringify({ transaction_id: 'tx-short-signature', status: 'paid' });

    await expect(
      service.processPaymentWebhook(
        'FASTFLOW',
        'sha256=abc',
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      ),
    ).rejects.toThrow('Assinatura do webhook de pagamento invalida.');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);
  });

  it.each([
    [
      'missing signature',
      undefined,
      Buffer.from(JSON.stringify({ transaction_id: 'tx-123', status: 'paid' })),
    ],
    [
      'missing raw body',
      createWebhookSignature(JSON.stringify({ transaction_id: 'tx-123', status: 'paid' })),
      undefined,
    ],
  ])(
    'rejects payment webhooks with %s before financial effects',
    async (_label, signature, rawBody) => {
      const fake = createFinancePrisma();
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        fake.credentials as never,
        fake.config as never,
      );
      await service.createReceivablePix(fake.receivable.id, actorUserId);
      fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
      fake.paymentIntents.at(0)!.providerTransactionId = 'tx-123';

      await expect(
        service.processPaymentWebhook('FASTFLOW', signature, rawBody, {
          transaction_id: 'tx-123',
          status: 'paid',
        }),
      ).rejects.toThrow();
      expect(fake.transactions).toHaveLength(0);
      expect(fake.webhookEvents).toHaveLength(0);
    },
  );

  it('rejects payment webhooks when the configured secret is absent', async () => {
    const fake = createFinancePrisma();
    fake.credentials.resolveWebhookAccess.mockRejectedValueOnce(new NotFoundException('missing'));
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-123';
    const rawPayload = JSON.stringify({ transaction_id: 'tx-123', status: 'paid' });

    await expect(
      service.processPaymentWebhook(
        'FASTFLOW',
        createWebhookSignature(rawPayload),
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      ),
    ).rejects.toThrow('Webhook de pagamento nao autorizado.');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);
  });

  it('keeps repeated paid webhooks idempotent', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTPAY';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-456';
    const rawPayload = JSON.stringify({ transaction_id: 'tx-456', status: 'paid' });

    await service.processPaymentWebhook(
      'FASTPAY',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );
    await service.processPaymentWebhook(
      'FASTPAY',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );

    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookEvents).toHaveLength(1);
  });

  it('keeps numeric and string webhook transaction IDs idempotent for the same FastFlow event', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = '75148';
    const numericPayload = JSON.stringify({
      transaction_id: 75148,
      status: 'paid',
      payment_provider: 'fastflow',
    });
    const stringPayload = JSON.stringify({
      transaction_id: '75148',
      status: 'paid',
      payment_provider: 'fastflow',
    });

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(numericPayload),
      Buffer.from(numericPayload),
      JSON.parse(numericPayload),
    );
    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(stringPayload),
      Buffer.from(stringPayload),
      JSON.parse(stringPayload),
    );

    expect(fake.transactions).toHaveLength(1);
    expect(fake.webhookEvents).toHaveLength(1);
    expect(fake.webhookEvents.at(0)).toMatchObject({
      providerTransactionId: '75148',
      status: 'paid',
      eventKey: 'transaction.paid',
    });
  });

  it('keeps approved and paid webhooks as distinct idempotent transaction states', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-approved-paid';

    const approvedPayload = JSON.stringify({
      transaction_id: 'tx-approved-paid',
      status: 'approved',
      payment_provider: 'fastflow',
    });
    const paidPayload = JSON.stringify({
      transaction_id: 'tx-approved-paid',
      status: 'paid',
      payment_provider: 'fastflow',
    });

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(approvedPayload),
      Buffer.from(approvedPayload),
      JSON.parse(approvedPayload),
    );
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(paidPayload),
      Buffer.from(paidPayload),
      JSON.parse(paidPayload),
    );
    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(paidPayload),
      Buffer.from(paidPayload),
      JSON.parse(paidPayload),
    );

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'PAYMENT_REGISTERED')).toHaveLength(1);
    expect(fake.webhookEvents.map((event) => event.eventKey)).toEqual([
      'transaction.approved',
      'transaction.paid',
    ]);
  });

  it('rejects provider mismatch from a signed transaction payload', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-provider-mismatch';
    const rawPayload = JSON.stringify({
      transaction_id: 'tx-provider-mismatch',
      status: 'paid',
      payment_provider: 'fastpay',
    });

    await expect(
      service.processPaymentWebhook(
        'FASTFLOW',
        createWebhookSignature(rawPayload),
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      ),
    ).rejects.toThrow('Provider do webhook nao corresponde a rota informada.');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);
  });

  it('accepts legacy nested transaction payloads without making them the primary contract', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTPAY';
    fake.paymentIntents.at(0)!.providerTransactionId = 'legacy-tx';
    const rawPayload = JSON.stringify({
      event: 'transaction.paid',
      data: { transaction_id: 'legacy-tx', status: 'paid' },
    });

    await service.processPaymentWebhook(
      'FASTPAY',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it('keeps root transaction fields authoritative when legacy data is also present', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-root-wins';
    const rawPayload = JSON.stringify({
      event: 'transaction.paid',
      transaction_id: 'tx-root-wins',
      status: 'paid',
      payment_provider: 'fastflow',
      data: { transaction_id: 'tx-legacy-wrong', status: 'expired' },
    });

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );

    expect(fake.paymentIntents.at(0)).toMatchObject({ status: 'PAID', externalStatus: 'paid' });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
  });

  it.each([
    ['commission.calculated', 'commission-1'],
    ['withdrawal.status_changed', 'withdrawal-1'],
    ['med.created', 'med-1'],
  ])(
    'ignores signed non-transaction payment event %s without financial effects',
    async (event, id) => {
      const fake = createFinancePrisma();
      const service = new FinanceService(
        fake.prisma as never,
        fake.provider,
        fake.credentials as never,
        fake.config as never,
      );
      const rawPayload = JSON.stringify({ event, id });

      const result = await service.processPaymentWebhook(
        'FASTFLOW',
        createWebhookSignature(rawPayload),
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      );

      expect(result).toEqual({ ignored: true, reason: 'unsupported_payment_event' });
      expect(fake.receivable.status).toBe('PENDENTE');
      expect(fake.transactions).toHaveLength(0);
      expect(fake.webhookEvents).toHaveLength(0);
    },
  );

  it('rejects signed unknown events safely without financial effects', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    const rawPayload = JSON.stringify({ event: 'account.updated', id: 'event-unknown' });

    await expect(
      service.processPaymentWebhook(
        'FASTFLOW',
        createWebhookSignature(rawPayload),
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      ),
    ).rejects.toThrow('Evento de webhook de pagamento nao suportado.');
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.webhookEvents).toHaveLength(0);
  });

  it.each([
    ['pending', 'WAITING_PAYMENT'],
    ['approved', 'WAITING_PAYMENT'],
    ['expired', 'EXPIRED'],
    ['refunded', 'REFUNDED'],
  ])('processes flat %s webhook without receivable write-off', async (externalStatus, status) => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = `tx-${externalStatus}`;
    const rawPayload = JSON.stringify({
      transaction_id: `tx-${externalStatus}`,
      status: externalStatus,
      payment_provider: 'fastflow',
    });

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );

    expect(fake.paymentIntents.at(0)).toMatchObject({ status, externalStatus });
    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
  });

  it('preserves receivable and financial history when a paid webhook is later refunded', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-paid-refunded';
    const paidPayload = JSON.stringify({
      transaction_id: 'tx-paid-refunded',
      status: 'paid',
      payment_provider: 'fastflow',
    });
    const refundedPayload = JSON.stringify({
      transaction_id: 'tx-paid-refunded',
      status: 'refunded',
      payment_provider: 'fastflow',
    });

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(paidPayload),
      Buffer.from(paidPayload),
      JSON.parse(paidPayload),
    );
    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(refundedPayload),
      Buffer.from(refundedPayload),
      JSON.parse(refundedPayload),
    );

    expect(fake.paymentIntents.at(0)).toMatchObject({
      status: 'REFUNDED',
      externalStatus: 'refunded',
    });
    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.transactions).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'PAYMENT_REGISTERED')).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'PIX_PAYMENT_STATUS_UPDATED')).toHaveLength(
      1,
    );
  });

  it('does not write off approved or refunded statuses from provider callbacks', async () => {
    const fake = createFinancePrisma();
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.paymentIntents.at(0)!.provider = 'FASTFLOW';
    fake.paymentIntents.at(0)!.providerTransactionId = 'tx-789';

    for (const status of ['approved', 'refunded']) {
      const rawPayload = JSON.stringify({ transaction_id: 'tx-789', status });
      await service.processPaymentWebhook(
        'FASTFLOW',
        createWebhookSignature(rawPayload),
        Buffer.from(rawPayload),
        JSON.parse(rawPayload),
      );
    }

    expect(fake.receivable.status).toBe('PENDENTE');
    expect(fake.transactions).toHaveLength(0);
    expect(fake.paymentIntents.at(0)).toMatchObject({
      status: 'REFUNDED',
      externalStatus: 'refunded',
    });
  });

  it('creates a registered-client manual charge with payer snapshot and no financial transaction', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    const created = await service.createManualCharge(
      {
        description: 'Setup premium',
        categoryId: fake.entryCategory.id,
        amount: 75.5,
        dueDate: '2026-10-20',
        payerType: ManualChargePayerType.REGISTERED_CLIENT,
        clientId: fake.client.id,
        idempotencyKey: 'manual-key-registered',
      },
      actorUserId,
    );

    expect(created).toMatchObject({
      purpose: 'MANUAL_CHARGE',
      status: 'PENDENTE',
      clientId: fake.client.id,
      clientReferenceId: null,
      payerName: fake.client.name,
      payerPhoneNormalized: fake.client.phoneNormalized,
      financialCategoryId: fake.entryCategory.id,
    });
    expect(fake.transactions).toHaveLength(0);
    expect(fake.auditEvents).toContainEqual(
      expect.objectContaining({ eventType: 'MANUAL_CHARGE_CREATED' }),
    );
  });

  it('creates a guest manual charge, normalizes phone, and returns idempotently', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const dto = {
      description: 'Cobranca avulsa guest',
      categoryId: fake.entryCategory.id,
      amount: 88.75,
      dueDate: '2026-10-21',
      payerType: ManualChargePayerType.GUEST,
      payerName: 'Cliente Avulso',
      payerPhone: '(11) 98888-7777',
      idempotencyKey: 'manual-key-guest',
    };

    const first = await service.createManualCharge(dto, actorUserId);
    const second = await service.createManualCharge(dto, actorUserId);

    expect(first.id).toBe(second.id);
    expect(first).toMatchObject({
      purpose: 'MANUAL_CHARGE',
      clientId: null,
      clientReferenceId: null,
      payerName: 'Cliente Avulso',
      payerPhoneNormalized: '5511988887777',
    });
    expect(
      fake.auditEvents.filter((event) => event.eventType === 'MANUAL_CHARGE_CREATED'),
    ).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
  });

  it('serializes concurrent manual charge creation with the same idempotency key', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const dto = {
      description: 'Cobranca avulsa concorrente',
      categoryId: fake.entryCategory.id,
      amount: 91.25,
      dueDate: '2026-10-21',
      payerType: ManualChargePayerType.GUEST,
      payerName: 'Cliente Concorrente',
      payerPhone: '(11) 97777-6666',
      idempotencyKey: 'manual-key-concurrent',
    };

    const [first, second] = await Promise.all([
      service.createManualCharge(dto, actorUserId),
      service.createManualCharge(dto, actorUserId),
    ]);

    expect(second.id).toBe(first.id);
    expect(
      fake.auditEvents.filter((event) => event.eventType === 'MANUAL_CHARGE_CREATED'),
    ).toHaveLength(1);
    expect(fake.tx.$executeRawUnsafe).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      'manual-charge:manual-key-concurrent',
    );
  });

  it('rejects an idempotency replay with a divergent manual charge payload', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);
    const dto = {
      description: 'Cobranca avulsa original',
      categoryId: fake.entryCategory.id,
      amount: 88.75,
      dueDate: '2026-10-21',
      payerType: ManualChargePayerType.GUEST,
      payerName: 'Cliente Avulso',
      payerPhone: '(11) 98888-7777',
      idempotencyKey: 'manual-key-divergent',
    };

    await service.createManualCharge(dto, actorUserId);

    await expect(service.createManualCharge({ ...dto, amount: 99.5 }, actorUserId)).rejects.toThrow(
      'ja pertence a outra cobranca avulsa',
    );
    expect(
      fake.auditEvents.filter((event) => event.eventType === 'MANUAL_CHARGE_CREATED'),
    ).toHaveLength(1);
  });

  it('creates an international guest manual charge with a canonical E.164 snapshot', async () => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    const receivable = await service.createManualCharge(
      {
        description: 'Cobranca internacional',
        categoryId: fake.entryCategory.id,
        amount: 88.75,
        dueDate: '2026-10-21',
        payerType: ManualChargePayerType.GUEST,
        payerName: 'Cliente Internacional',
        payerPhone: '+351 912 345 678',
        idempotencyKey: 'manual-key-international',
      },
      actorUserId,
    );

    expect(receivable).toMatchObject({
      payerPhone: '+351 912 345 678',
      payerPhoneNormalized: '351912345678',
    });
    expect(fake.auditEvents).toHaveLength(1);
    expect(fake.provider.createPix).not.toHaveBeenCalled();
  });

  it.each([
    [
      'registered client inexistente',
      { payerType: ManualChargePayerType.REGISTERED_CLIENT, clientId: 'missing-client' },
    ],
    [
      'guest sem nome',
      {
        payerType: ManualChargePayerType.GUEST,
        payerName: ' ',
        payerPhone: '(11) 98888-7777',
      },
    ],
    [
      'guest sem telefone',
      {
        payerType: ManualChargePayerType.GUEST,
        payerName: 'Cliente Avulso',
        payerPhone: undefined,
      },
    ],
    [
      'telefone invalido',
      {
        payerType: ManualChargePayerType.GUEST,
        payerName: 'Cliente Avulso',
        payerPhone: '123',
      },
    ],
  ])('rejects manual charge creation for %s', async (_label, overrides) => {
    const fake = createFinancePrisma();
    const service = createFinanceService(fake);

    await expect(
      service.createManualCharge(
        {
          description: 'Cobranca avulsa invalida',
          categoryId: fake.entryCategory.id,
          amount: 50,
          dueDate: '2026-10-21',
          payerName: 'Cliente Avulso',
          payerPhone: '(11) 98888-7777',
          idempotencyKey: `manual-key-${_label}`,
          ...overrides,
        } as never,
        actorUserId,
      ),
    ).rejects.toThrow();
    expect(fake.transactions).toHaveLength(0);
    expect(fake.auditEvents).toHaveLength(0);
  });

  it.each([
    ['categoria inexistente', 'missing-category'],
    ['categoria SAIDA', '33333333-3333-4333-8333-333333333333'],
    ['categoria inativa', '11111111-1111-4111-8111-111111111111'],
  ])('rejects manual charge creation with %s', async (_label, categoryId) => {
    const fake = createFinancePrisma();
    if (_label === 'categoria inativa') fake.entryCategory.active = false;
    const service = createFinanceService(fake);

    await expect(
      service.createManualCharge(
        {
          description: 'Cobranca avulsa categoria invalida',
          categoryId,
          amount: 50,
          dueDate: '2026-10-21',
          payerType: ManualChargePayerType.GUEST,
          payerName: 'Cliente Avulso',
          payerPhone: '(11) 98888-7777',
          idempotencyKey: `manual-key-${_label}`,
        },
        actorUserId,
      ),
    ).rejects.toThrow();
    expect(fake.transactions).toHaveLength(0);
  });

  it('generates default and explicit-provider PIX for manual charges without requiring Client', async () => {
    const fake = createFinancePrisma();
    makeManualCharge(fake);
    const service = createFinanceService(fake);

    const first = await service.createReceivablePix(fake.receivable.id, actorUserId);
    const second = await service.createReceivablePix(fake.receivable.id, actorUserId);

    expect(first.id).toBe(second.id);
    expect(fake.provider.createPix).toHaveBeenCalledTimes(1);
    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({
        clientName: 'Pagador Avulso',
        payerPhone: '5511988887777',
      }),
    );
    expect(fake.auditEvents).toContainEqual(expect.objectContaining({ eventType: 'PIX_CREATED' }));

    fake.paymentIntents[0]!.status = 'EXPIRED';
    const fastPay = await service.createReceivablePix(fake.receivable.id, actorUserId, {
      provider: 'FASTPAY',
    });
    expect(fastPay.provider).toBe('FASTPAY');
  });

  it('uses client preference for registered-client manual charge PIX without explicit provider', async () => {
    const fake = createFinancePrisma();
    fake.client.preferredPixProvider = 'FASTPAY';
    makeManualCharge(fake, true);
    const service = createFinanceService(fake);

    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);

    expect(intent.provider).toBe('FASTPAY');
    expect(fake.provider.createPix).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'FASTPAY',
        clientName: fake.client.name,
        payerPhone: fake.client.phoneNormalized,
      }),
    );
  });

  it('settles manual charge PIX with persisted category and no cycle side effects', async () => {
    const fake = createFinancePrisma();
    makeManualCharge(fake);
    const { cycle } = createCycleRecorder(fake);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      {} as never,
      fake.config as never,
      undefined,
      cycle as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId);
    fake.provider.getPixStatus.mockResolvedValue({
      provider: intent.provider,
      providerTransactionId: intent.providerTransactionId,
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-10-20T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });

    await service.syncPaymentIntent(intent.id, actorUserId);
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.receivable.status).toBe('PAGO');
    expect(fake.receivable.paidAt).toEqual(parseBusinessDate('2026-10-20'));
    expect(fake.transactions).toHaveLength(1);
    expect(fake.transactions[0]).toMatchObject({
      type: 'ENTRADA',
      origin: 'RECEIVABLE_PAYMENT',
      receivableId: fake.receivable.id,
      categoryId: fake.entryCategory.id,
      clientId: null,
      clientReferenceId: null,
      amount: new Prisma.Decimal('75.50'),
      description: fake.receivable.description,
    });
    expect(fake.auditEvents.filter((event) => event.eventType === 'PAID')).toHaveLength(1);
    expect(cycle.ensureCurrentCycleReceivable).not.toHaveBeenCalled();
    expect(fake.events.filter((event) => event.type === 'PAYMENT_REGISTERED')).toHaveLength(0);
  });

  it('settles paid manual charge webhook once and keeps sync replay idempotent', async () => {
    const fake = createFinancePrisma();
    makeManualCharge(fake, true);
    const service = new FinanceService(
      fake.prisma as never,
      fake.provider,
      fake.credentials as never,
      fake.config as never,
    );
    const intent = await service.createReceivablePix(fake.receivable.id, actorUserId, {
      provider: 'FASTFLOW',
    });
    fake.paymentIntents[0]!.providerTransactionId = 'manual-webhook-tx';
    fake.provider.getPixStatus.mockResolvedValue({
      provider: 'FASTFLOW',
      providerTransactionId: 'manual-webhook-tx',
      externalStatus: 'paid',
      externalDepixId: null,
      blockchainTxId: null,
      status: 'PAID',
      paidAt: new Date('2026-10-20T15:00:00.000Z'),
      failureCode: null,
      failureMessage: null,
    });
    const rawPayload = JSON.stringify({
      event: 'transaction.paid',
      transaction_id: 'manual-webhook-tx',
      status: 'paid',
      payment_provider: 'fastflow',
    });

    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );
    await service.processPaymentWebhook(
      'FASTFLOW',
      createWebhookSignature(rawPayload),
      Buffer.from(rawPayload),
      JSON.parse(rawPayload),
    );
    await service.syncPaymentIntent(intent.id, actorUserId);

    expect(fake.transactions).toHaveLength(1);
    expect(fake.auditEvents.filter((event) => event.eventType === 'PAID')).toHaveLength(1);
    expect(fake.events.filter((event) => event.type === 'PAYMENT_REGISTERED')).toHaveLength(1);
    expect(fake.transactions[0]).toMatchObject({
      categoryId: fake.entryCategory.id,
      clientId: fake.client.id,
      clientReferenceId: null,
    });
  });

  it('cancels pending manual charge with audit event and without financial transaction', async () => {
    const fake = createFinancePrisma();
    makeManualCharge(fake);
    const service = createFinanceService(fake);

    const canceled = await service.cancelReceivable(
      fake.receivable.id,
      { reason: 'Solicitacao do pagador' },
      actorUserId,
    );

    expect(canceled).toMatchObject({ status: 'CANCELADO', cancelReason: 'Solicitacao do pagador' });
    expect(fake.transactions).toHaveLength(0);
    expect(fake.auditEvents).toContainEqual(expect.objectContaining({ eventType: 'CANCELED' }));
    expect(fake.events).toHaveLength(0);
    expect(fake.tx.messageDispatch.updateMany).not.toHaveBeenCalled();
  });

  it.each(['Paulo', 'Malael', 'Thayssa', 'MAIQUISON'])(
    'adopts legacy MOCK reservation for %s as history only without financial effects',
    async (clientName) => {
      const fake = createFinancePrisma();
      const intent = seedLegacyUncertainIntent(fake, clientName);
      const service = createFinanceService(fake);
      fake.provider.getPixTransactionWithAccess.mockResolvedValue(
        uncertainRecoveryTransaction({
          providerTransactionId: clientName === 'MAIQUISON' ? '193023' : `legacy-${clientName}`,
        }),
      );

      const preview = await service.previewUncertainPixRecovery(
        intent.id,
        {
          provider: 'FASTFLOW',
          providerTransactionId: clientName === 'MAIQUISON' ? '193023' : `legacy-${clientName}`,
          credentialId: 'credential-fastflow',
        },
        actorUserId,
      );
      expect(preview).toMatchObject({ adoptable: true, historicalOnly: true });

      const adopted = await service.confirmUncertainPixRecovery(
        intent.id,
        {
          reviewId: preview.reviewId,
          justification: 'Vinculo historico comprovado pelo operador.',
        },
        actorUserId,
      );

      expect(adopted).toMatchObject({
        provider: 'FASTFLOW',
        providerTransactionId: clientName === 'MAIQUISON' ? '193023' : `legacy-${clientName}`,
        pixCopyPaste: null,
        qrCodeData: null,
        recoveryMode: 'HISTORICAL_ONLY',
      });
      expect(fake.receivable).toMatchObject({ status: 'PAGO' });
      expect(fake.transactions).toHaveLength(0);
      expect(fake.auditEvents).toHaveLength(0);
    },
  );

  it('keeps simultaneous recovery confirmation idempotent', async () => {
    const fake = createFinancePrisma();
    const intent = seedLegacyUncertainIntent(fake);
    const service = createFinanceService(fake);
    fake.provider.getPixTransactionWithAccess.mockResolvedValue(uncertainRecoveryTransaction());
    const preview = await service.previewUncertainPixRecovery(
      intent.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '193023',
        credentialId: 'credential-fastflow',
      },
      actorUserId,
    );

    const [first, second] = await Promise.all([
      service.confirmUncertainPixRecovery(
        intent.id,
        { reviewId: preview.reviewId, justification: 'Primeira confirmacao administrativa.' },
        actorUserId,
      ),
      service.confirmUncertainPixRecovery(
        intent.id,
        { reviewId: preview.reviewId, justification: 'Confirmacao concorrente idempotente.' },
        actorUserId,
      ),
    ]);

    expect(first.providerTransactionId).toBe('193023');
    expect(second.providerTransactionId).toBe('193023');
    expect(fake.paymentIntentRecoveryReviews).toHaveLength(1);
    expect(fake.transactions).toHaveLength(0);
  });

  it('blocks recovery when the provider transaction is linked to another receivable', async () => {
    const fake = createFinancePrisma();
    const intent = seedLegacyUncertainIntent(fake);
    fake.paymentIntents.push({
      ...intent,
      id: 'other-intent',
      receivableId: 'other-receivable',
      provider: 'FASTFLOW',
      providerTransactionId: '193023',
    });
    const service = createFinanceService(fake);
    fake.provider.getPixTransactionWithAccess.mockResolvedValue(uncertainRecoveryTransaction());

    const preview = await service.previewUncertainPixRecovery(
      intent.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '193023',
        credentialId: 'credential-fastflow',
      },
      actorUserId,
    );

    expect(preview.adoptable).toBe(false);
    expect(preview.blockers).toContainEqual(
      expect.objectContaining({ code: 'TRANSACTION_ALREADY_LINKED' }),
    );
  });

  it('revalidates the exact credential at confirmation time', async () => {
    const fake = createFinancePrisma();
    const intent = seedLegacyUncertainIntent(fake);
    const service = createFinanceService(fake);
    fake.provider.getPixTransactionWithAccess.mockResolvedValue(uncertainRecoveryTransaction());
    const preview = await service.previewUncertainPixRecovery(
      intent.id,
      {
        provider: 'FASTFLOW',
        providerTransactionId: '193023',
        credentialId: 'credential-fastflow',
      },
      actorUserId,
    );
    fake.credentials.resolvePixRecoveryAccess.mockResolvedValueOnce({
      provider: 'FASTFLOW',
      token: 'rotated-token',
      credentialId: 'credential-fastflow',
      environment: 'PRODUCTION',
      credentialFingerprint: 'sha256:rotated',
      accountIdHash: 'sha256:account:rotated',
      proofExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    await expect(
      service.confirmUncertainPixRecovery(
        intent.id,
        { reviewId: preview.reviewId, justification: 'Tentativa apos troca de credencial.' },
        actorUserId,
      ),
    ).rejects.toThrow('credencial e conta selecionadas');
    expect(fake.paymentIntents[0]).toMatchObject({ provider: 'MOCK', providerTransactionId: null });
  });
});
