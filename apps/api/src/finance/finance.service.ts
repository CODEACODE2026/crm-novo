import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import {
  FinancialTransactionOrigin,
  FinancialTransactionType,
  PaymentProviderCode,
  PaymentProviderEnvironment,
  PaymentIntentStatus,
  Prisma,
  ReceivablePurpose,
} from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { ReceivableCycleService } from '../receivable-cycle/receivable-cycle.service';
import { RecoveryService } from '../recovery/recovery.service';
import { ReferralsService } from '../referrals/referrals.service';
import {
  addCalendarMonthsPreservingAnchor,
  formatBusinessDate,
  formatSaoPauloBusinessDate,
  parseBusinessDate,
  parseSaoPauloBusinessDate,
  getBusinessDateDay,
} from '../clients/utils/business-date';
import { resolveBrazilianOperationalPhone } from '../common/phone/brazilian-operational-phone';
import { resolveCanonicalPhoneIdentity } from '../common/phone/canonical-phone-identity';
import { getReceivableDisplayStatus } from '../renewals/receivable-presenter';
import { CancelReceivableDto } from './dto/cancel-receivable.dto';
import { CreateFinancialCategoryDto } from './dto/create-financial-category.dto';
import { CreateManualChargeDto, ManualChargePayerType } from './dto/create-manual-charge.dto';
import {
  AuthorizeIdenticalManualChargeAttemptDto,
  AuthorizeNextManualChargeAttemptDto,
  BeginManualChargeConversationAttemptDto,
  CreateConversationManualChargeDto,
  DiscardManualChargeAttemptDto,
} from './dto/manual-charge-conversation-attempt.dto';
import { CreateManualTransactionDto } from './dto/create-manual-transaction.dto';
import {
  CreateReceivablePixDto,
  CreateReceivablesPixDto,
  ReplaceReceivablesPixDto,
} from './dto/create-receivables-pix.dto';
import { FinancialSummaryDto } from './dto/financial-summary.dto';
import { ListFinancialTransactionsDto } from './dto/list-financial-transactions.dto';
import { ListReceivablesDto } from './dto/list-receivables.dto';
import { PaymentIntentsSummaryDto } from './dto/payment-intents-summary.dto';
import { PayReceivableDto } from './dto/pay-receivable.dto';
import { PayReceivablesDto } from './dto/pay-receivables.dto';
import {
  ReconcileReceivablePixDto,
  ReconcileReceivablePixPreviewDto,
} from './dto/reconcile-receivable-pix.dto';
import {
  ConfirmUncertainPixRecoveryDto,
  PreviewUncertainPixRecoveryDto,
} from './dto/recover-uncertain-pix.dto';
import {
  RecoverReceivablePixReplacementDto,
  RecoverReceivablePixReplacementPreviewDto,
  ReplaceReceivablePixDto,
  ReplaceReceivablePixPreviewDto,
} from './dto/replace-receivable-pix.dto';
import { UpdateFinancialCategoryDto } from './dto/update-financial-category.dto';
import { UpdateManualTransactionDto } from './dto/update-manual-transaction.dto';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
  type PaymentProviderPix,
  type PixProviderCredentialAccess,
  type PaymentProviderStatus,
  type PaymentProviderTransaction,
} from './payments/payment-provider';
import { paymentProviderDisplayName } from './payments/client-pix-provider-preference';
import { PaymentProviderCredentialsService } from './payments/payment-provider-credentials.service';

const pageSizeLimit = 100;
const activePixStatuses: PaymentIntentStatus[] = ['CREATED', 'WAITING_PAYMENT'];
const receivedTransactionOrigins: FinancialTransactionOrigin[] = [
  'RECEIVABLE_PAYMENT',
  'LEGACY_IMPORT',
];
const pixExpirationMinutes = 30;
const identicalManualChargeAuthorizationMinutes = 10;
const pixRecoveryReviewMinutes = 10;

class PixLateResultError extends ConflictException {
  constructor(
    message: string,
    readonly providerTransactionId: string | number,
  ) {
    super(message);
  }
}
const supportedTransactionWebhookEvents = new Set([
  'transaction.created',
  'transaction.approved',
  'transaction.paid',
  'transaction.expired',
  'transaction.refunded',
]);
const ignoredPaymentWebhookEvents = [
  'commission.calculated',
  'withdrawal.created',
  'withdrawal.tx_id_provided',
  'withdrawal.status_changed',
  'med.created',
];

type ClientReceivableHistoryGroup = 'OPEN' | 'PAID' | 'CANCELED' | 'OTHER';

type ReceivableWithRelations = Prisma.ReceivableGetPayload<{
  include: {
    client: true;
    clientReference: { include: { plan: true } };
    financialCategory: true;
    renewal: true;
    paymentTransaction: true;
    paymentIntents: { orderBy: { createdAt: 'desc' } };
  };
}>;

type TransactionWithRelations = Prisma.FinancialTransactionGetPayload<{
  include: {
    category: true;
    client: true;
    clientReference: true;
    receivable: { include: { clientReference: true } };
  };
}>;

type ReceivableListItem =
  | {
      createdAt: Date;
      date: Date;
      id: string;
      kind: 'RECEIVABLE';
      paidAt: Date | null;
      receivable: ReceivableWithRelations;
    }
  | {
      createdAt: Date;
      date: Date;
      id: string;
      kind: 'LEGACY_IMPORT';
      paidAt: Date;
      transaction: TransactionWithRelations;
    };

type PaymentWebhookStatus = PaymentProviderStatus & {
  eventKey: string;
};

type IgnoredPaymentWebhook = {
  ignored: true;
  reason: string;
};

type PaymentWebhookRequestMetadata = {
  requestId?: string;
  dataId?: string;
  topic?: string;
};

type VerifiedMercadoPagoWebhookSignature = {
  signatureDigest: string;
  timestampMilliseconds: number;
};

type MercadoPagoWebhookDeliveryIdentity = {
  accountIdHash: string;
  environment: 'TEST';
  paymentIntentId: string;
  requestId: string;
  resourceId: string;
  signatureDigest: string;
  signatureTimestamp: bigint;
};

type AuthenticatedWebhookAccess = {
  secret: string;
  access: PixProviderCredentialAccess;
};

type PixReconciliationBlocker = {
  code: string;
  message: string;
};

type PixReplacementBlocker = {
  code: string;
  message: string;
};

type PixRecoveryCredentialIdentity = {
  credentialId: string;
  environment: PaymentProviderEnvironment;
  credentialFingerprint: string | null;
  accountIdHash: string | null;
  proofExpiresAt: Date | null;
};

type UncertainPixRecoveryBlocker = PixReconciliationBlocker;

type GroupReceivable = Prisma.ReceivableGetPayload<{
  include: {
    client: true;
    clientReference: { include: { plan: true } };
    paymentTransaction: true;
  };
}>;

type ActivePixConflictIntent = Prisma.PaymentIntentGetPayload<{
  include: {
    receivable: {
      include: {
        clientReference: true;
      };
    };
    paymentGroup: {
      include: {
        items: {
          include: {
            receivable: {
              include: {
                clientReference: true;
              };
            };
          };
          orderBy: { createdAt: 'asc' };
        };
      };
    };
  };
}>;

@Injectable()
export class FinanceService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly paymentProvider: PaymentProvider,
    @Inject(PaymentProviderCredentialsService)
    private readonly paymentCredentials: PaymentProviderCredentialsService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Optional()
    @Inject(ReferralsService)
    private readonly referralsService?: ReferralsService,
    @Optional()
    @Inject(ReceivableCycleService)
    private readonly receivableCycleService?: ReceivableCycleService,
    @Optional()
    @Inject(RecoveryService)
    private readonly recoveryService?: RecoveryService,
  ) {}

  async listCategories() {
    const categories = await this.prisma.financialCategory.findMany({
      orderBy: [{ type: 'asc' }, { active: 'desc' }, { name: 'asc' }],
    });

    return categories;
  }

  async getCategory(id: string) {
    const category = await this.prisma.financialCategory.findUnique({ where: { id } });

    if (!category) {
      throw new NotFoundException('Categoria financeira nao encontrada.');
    }

    return category;
  }

  async createCategory(dto: CreateFinancialCategoryDto) {
    const name = this.normalizeCategoryName(dto.name);
    await this.ensureCategoryNameAvailable(name, dto.type);

    try {
      return await this.prisma.financialCategory.create({
        data: {
          name,
          type: dto.type,
          active: dto.active ?? true,
        },
      });
    } catch (error) {
      this.handleCategoryError(error);
    }
  }

  async updateCategory(id: string, dto: UpdateFinancialCategoryDto) {
    const existing = await this.getCategory(id);
    const name = dto.name !== undefined ? this.normalizeCategoryName(dto.name) : undefined;
    const type = dto.type ?? existing.type;

    if (dto.type !== undefined && dto.type !== existing.type) {
      const linkedTransactions = await this.prisma.financialTransaction.count({
        where: { categoryId: id },
      });

      if (linkedTransactions > 0) {
        throw new ConflictException(
          'Categoria financeira com movimentacoes vinculadas nao pode mudar de tipo.',
        );
      }
    }

    if (name !== undefined || dto.type !== undefined) {
      await this.ensureCategoryNameAvailable(name ?? existing.name, type, id);
    }

    try {
      return await this.prisma.financialCategory.update({
        where: { id },
        data: {
          ...(name !== undefined ? { name } : {}),
          ...(dto.type !== undefined ? { type: dto.type } : {}),
          ...(dto.active !== undefined ? { active: dto.active } : {}),
        },
      });
    } catch (error) {
      this.handleCategoryError(error);
    }
  }

  async removeCategory(id: string) {
    await this.getCategory(id);

    const linkedTransactions = await this.prisma.financialTransaction.count({
      where: { categoryId: id },
    });

    if (linkedTransactions > 0) {
      return this.prisma.financialCategory.update({
        where: { id },
        data: { active: false },
      });
    }

    return this.prisma.financialCategory.delete({ where: { id } });
  }

  async listReceivables(query: ListReceivablesDto) {
    const page = query.page ?? 1;
    const pageSize = Math.min(query.pageSize ?? 20, pageSizeLimit);
    const where = this.buildReceivableWhere(query);
    const includeLegacyPaid = !query.status || query.status === 'PAGO';
    const legacyWhere = includeLegacyPaid ? this.buildLegacyImportPaidWhere(query) : null;
    const windowSize = (page - 1) * pageSize + pageSize;
    const useClientHistoryOrder = Boolean(query.clientId);
    const useOperationalDueDateOrder = !useClientHistoryOrder && query.sort === 'dueDateAsc';
    const fallbackDateSort = useOperationalDueDateOrder ? 'asc' : 'desc';
    const listTake = useClientHistoryOrder ? undefined : windowSize;
    const receivableOrderBy: Prisma.ReceivableOrderByWithRelationInput[] = useClientHistoryOrder
      ? [
          { paidAt: { sort: 'desc', nulls: 'last' } },
          { dueDate: 'desc' },
          { createdAt: 'desc' },
          { id: 'asc' },
        ]
      : [{ dueDate: fallbackDateSort }, { createdAt: fallbackDateSort }, { id: 'asc' }];
    const legacyOrderBy: Prisma.FinancialTransactionOrderByWithRelationInput[] = [
      { transactionDate: fallbackDateSort },
      { createdAt: fallbackDateSort },
      { id: 'asc' },
    ];

    const receivableListQuery = this.prisma.receivable.findMany({
      where,
      include: {
        client: true,
        clientReference: { include: { plan: true } },
        financialCategory: true,
        renewal: true,
        paymentTransaction: true,
        paymentIntents: { orderBy: { createdAt: 'desc' } },
      },
      orderBy: receivableOrderBy,
      ...(listTake ? { take: listTake } : {}),
    });
    const receivableCountQuery = this.prisma.receivable.count({ where });

    const [receivableItems, receivableTotal, legacyItems, legacyTotal] = legacyWhere
      ? await this.prisma.$transaction([
          receivableListQuery,
          receivableCountQuery,
          this.prisma.financialTransaction.findMany({
            where: legacyWhere,
            include: {
              category: true,
              client: true,
              clientReference: true,
              receivable: { include: { clientReference: true } },
            },
            orderBy: legacyOrderBy,
            ...(listTake ? { take: listTake } : {}),
          }),
          this.prisma.financialTransaction.count({ where: legacyWhere }),
        ])
      : [...(await this.prisma.$transaction([receivableListQuery, receivableCountQuery])), [], 0];

    const offset = (page - 1) * pageSize;
    const mergedItems: ReceivableListItem[] = [
      ...receivableItems.map((receivable) => ({
        createdAt: receivable.createdAt,
        date: receivable.dueDate,
        id: receivable.id,
        kind: 'RECEIVABLE' as const,
        paidAt: receivable.paidAt,
        receivable,
      })),
      ...legacyItems.map((transaction) => ({
        createdAt: transaction.createdAt,
        date: transaction.transactionDate,
        id: transaction.id,
        kind: 'LEGACY_IMPORT' as const,
        paidAt: transaction.transactionDate,
        transaction,
      })),
    ];

    mergedItems.sort((a, b) => {
      if (useClientHistoryOrder) {
        return this.compareClientReceivableHistoryItems(a, b);
      }

      const dateDiff = useOperationalDueDateOrder
        ? a.date.getTime() - b.date.getTime()
        : b.date.getTime() - a.date.getTime();
      if (dateDiff !== 0) return dateDiff;
      const createdAtDiff = useOperationalDueDateOrder
        ? a.createdAt.getTime() - b.createdAt.getTime()
        : b.createdAt.getTime() - a.createdAt.getTime();
      if (createdAtDiff !== 0) return createdAtDiff;
      return a.id.localeCompare(b.id);
    });

    const items = mergedItems.slice(offset, offset + pageSize);
    const total = receivableTotal + legacyTotal;

    return {
      items: items.map((item) =>
        item.kind === 'RECEIVABLE'
          ? this.presentReceivable(item.receivable)
          : this.presentLegacyImportReceivable(item.transaction),
      ),
      pagination: this.presentPagination(page, pageSize, total),
    };
  }

  private compareClientReceivableHistoryItems(a: ReceivableListItem, b: ReceivableListItem) {
    const groupRank = {
      OPEN: 0,
      PAID: 1,
      CANCELED: 2,
      OTHER: 3,
    } satisfies Record<ClientReceivableHistoryGroup, number>;
    const aGroup = this.clientReceivableHistoryGroup(a);
    const bGroup = this.clientReceivableHistoryGroup(b);
    const rankDiff = groupRank[aGroup] - groupRank[bGroup];

    if (rankDiff !== 0) return rankDiff;

    if (aGroup === 'OPEN') {
      return this.compareDateCreatedId(a, b, 'asc');
    }

    if (aGroup === 'PAID') {
      return this.comparePaidHistoryItems(a, b);
    }

    return this.compareDateCreatedId(a, b, 'desc');
  }

  private clientReceivableHistoryGroup(item: ReceivableListItem): ClientReceivableHistoryGroup {
    if (item.kind === 'LEGACY_IMPORT') return 'PAID';
    if (item.receivable.status === 'PENDENTE') return 'OPEN';
    if (item.receivable.status === 'PAGO') return 'PAID';
    if (item.receivable.status === 'CANCELADO') return 'CANCELED';

    return 'OTHER';
  }

  private comparePaidHistoryItems(a: ReceivableListItem, b: ReceivableListItem) {
    const aPaidDate = a.paidAt ?? a.date;
    const bPaidDate = b.paidAt ?? b.date;
    const paidDateDiff = bPaidDate.getTime() - aPaidDate.getTime();

    if (paidDateDiff !== 0) return paidDateDiff;

    return this.compareDateCreatedId(a, b, 'desc');
  }

  private compareDateCreatedId(
    a: ReceivableListItem,
    b: ReceivableListItem,
    direction: 'asc' | 'desc',
  ) {
    const multiplier = direction === 'asc' ? 1 : -1;
    const dateDiff = (a.date.getTime() - b.date.getTime()) * multiplier;

    if (dateDiff !== 0) return dateDiff;

    const createdAtDiff = (a.createdAt.getTime() - b.createdAt.getTime()) * multiplier;

    if (createdAtDiff !== 0) return createdAtDiff;

    return a.id.localeCompare(b.id);
  }

  async receivablesSummary(query: ListReceivablesDto) {
    const baseWhere = this.buildReceivableWhere(query, { includeStatus: Boolean(query.status) });
    const today = parseBusinessDate(formatSaoPauloBusinessDate(new Date()));

    const summaryQueries = [
      this.prisma.receivable.aggregate({
        where: { AND: [baseWhere, { status: 'PENDENTE' }, { dueDate: { gte: today } }] },
        _sum: { amount: true },
      }),
      this.prisma.receivable.aggregate({
        where: { AND: [baseWhere, { status: 'PAGO' }] },
        _sum: { amount: true },
      }),
      this.prisma.receivable.aggregate({
        where: { AND: [baseWhere, { status: 'PENDENTE' }, { dueDate: { lt: today } }] },
        _sum: { amount: true },
      }),
      this.prisma.receivable.aggregate({
        where: { AND: [baseWhere, { status: 'CANCELADO' }] },
        _sum: { amount: true },
      }),
    ];
    const includeLegacyPaid = !query.status || query.status === 'PAGO';
    const [pending, paid, overdue, canceled, legacyPaid] = includeLegacyPaid
      ? await this.prisma.$transaction([
          ...summaryQueries,
          this.prisma.financialTransaction.aggregate({
            where: this.buildLegacyImportPaidWhere(query),
            _sum: { amount: true },
          }),
        ])
      : [
          ...(await this.prisma.$transaction(summaryQueries)),
          { _sum: { amount: new Prisma.Decimal(0) } },
        ];

    return {
      pendingAmount: this.formatDecimal(pending._sum.amount),
      paidAmount: this.formatDecimal(
        (paid!._sum.amount ?? new Prisma.Decimal(0)).plus(
          legacyPaid!._sum.amount ?? new Prisma.Decimal(0),
        ),
      ),
      overdueAmount: this.formatDecimal(overdue!._sum.amount),
      canceledAmount: this.formatDecimal(canceled!._sum.amount),
    };
  }

  async getReceivable(id: string) {
    const receivable = await this.prisma.receivable.findUnique({
      where: { id },
      include: {
        client: true,
        clientReference: { include: { plan: true } },
        financialCategory: true,
        renewal: true,
        paymentTransaction: true,
        paymentIntents: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!receivable) {
      throw new NotFoundException('Conta a receber nao encontrada.');
    }

    return this.presentReceivable(receivable);
  }

  async createManualCharge(dto: CreateManualChargeDto, actorUserId: string) {
    const description = dto.description.trim();
    const idempotencyKey = dto.idempotencyKey.trim();

    if (!description) {
      throw new BadRequestException('Descricao obrigatoria para cobranca avulsa.');
    }

    if (!idempotencyKey) {
      throw new BadRequestException('Chave de idempotencia obrigatoria.');
    }

    const dueDate = parseBusinessDate(dto.dueDate);
    const receivableId = await this.prisma.$transaction((tx) =>
      this.createManualChargeRecord(tx, dto, actorUserId, idempotencyKey, description, dueDate),
    );

    return this.loadPresentedManualCharge(receivableId);
  }

  async beginManualChargeConversationAttempt(
    dto: BeginManualChargeConversationAttemptDto,
    actorUserId: string,
  ) {
    const attemptId = await this.prisma.$transaction(async (tx) => {
      await this.acquireManualChargeConversationLock(tx, dto.conversationId);
      const conversation = await tx.whatsAppConversation.findUnique({
        where: { id: dto.conversationId },
        select: { id: true, status: true },
      });
      if (!conversation) throw new NotFoundException('Conversa WhatsApp nao encontrada.');
      if (conversation.status !== 'OPEN') {
        throw new ConflictException('Conversa encerrada nao pode iniciar cobranca avulsa.');
      }

      const existing = await tx.manualChargeConversationAttempt.findFirst({
        where: { conversationId: dto.conversationId, status: { in: ['DRAFT', 'CHARGE_CREATED'] } },
        orderBy: { createdAt: 'desc' },
      });
      if (existing) {
        await tx.manualChargeConversationAttemptEvent.create({
          data: {
            attemptId: existing.id,
            actorUserId,
            type: 'ATTEMPT_RECOVERED',
            metadata: { previousOperatorUserId: existing.operatorUserId },
          },
        });
        return existing.id;
      }

      const created = await tx.manualChargeConversationAttempt.create({
        data: {
          operatorUserId: actorUserId,
          conversationId: dto.conversationId,
          idempotencyKey: `chat-manual-charge:${randomUUID()}`,
        },
      });
      await tx.manualChargeConversationAttemptEvent.create({
        data: { attemptId: created.id, actorUserId, type: 'ATTEMPT_CREATED' },
      });
      return created.id;
    });

    return this.loadPresentedManualChargeAttempt(attemptId);
  }

  async createConversationManualCharge(
    attemptId: string,
    dto: CreateConversationManualChargeDto,
    actorUserId: string,
  ) {
    const description = dto.description.trim();
    if (!description) throw new BadRequestException('Descricao obrigatoria para cobranca avulsa.');
    const dueDate = parseBusinessDate(dto.dueDate);
    const receivableId = await this.prisma.$transaction(async (tx) => {
      const attempt = await tx.manualChargeConversationAttempt.findUnique({
        where: { id: attemptId },
      });
      if (!attempt) throw new NotFoundException('Tentativa de cobranca avulsa nao encontrada.');
      if (!attempt.conversationId) {
        throw new ConflictException('Tentativa pertence a uma conversa removida e esta encerrada.');
      }
      await this.acquireManualChargeConversationLock(tx, attempt.conversationId);
      const lockedAttempt = await tx.manualChargeConversationAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      });
      if (lockedAttempt.status === 'CLOSED') {
        throw new ConflictException('Tentativa encerrada. Recupere a tentativa ativa da conversa.');
      }

      const fullDto: CreateManualChargeDto = {
        ...dto,
        idempotencyKey: lockedAttempt.idempotencyKey,
      };
      const fingerprint = this.manualChargePayloadFingerprint(fullDto, description, dueDate);
      if (lockedAttempt.payloadFingerprint && lockedAttempt.payloadFingerprint !== fingerprint) {
        throw new ConflictException(
          'A tentativa ja pertence a outro payload. Recupere a cobranca ou autorize uma nova.',
        );
      }
      if (lockedAttempt.predecessorId) {
        const predecessorIdentity = await tx.manualChargeConversationAttempt.findUnique({
          where: { id: lockedAttempt.predecessorId },
          select: { receivableId: true },
        });
        if (predecessorIdentity?.receivableId) {
          await this.acquirePixCreationLocks(tx, [predecessorIdentity.receivableId]);
        }
        const predecessor = await tx.manualChargeConversationAttempt.findUnique({
          where: { id: lockedAttempt.predecessorId },
          include: {
            receivable: {
              include: {
                paymentIntents: { orderBy: { createdAt: 'desc' } },
                messageDispatches: { orderBy: { createdAt: 'desc' } },
              },
            },
          },
        });
        if (predecessor?.receivable) {
          const [groupedPaymentIntents, groupedMessageDispatches] = await Promise.all([
            tx.paymentIntent.findMany({
              where: {
                paymentGroup: {
                  items: { some: { receivableId: predecessor.receivable.id } },
                },
              },
              orderBy: { createdAt: 'desc' },
            }),
            tx.messageDispatch.findMany({
              where: {
                items: { some: { receivableId: predecessor.receivable.id } },
              },
              orderBy: { createdAt: 'desc' },
            }),
          ]);
          const blockers = this.manualChargeNextAttemptBlockers({
            paymentIntents: [...predecessor.receivable.paymentIntents, ...groupedPaymentIntents],
            messageDispatches: [
              ...predecessor.receivable.messageDispatches,
              ...groupedMessageDispatches,
            ],
          });
          if (blockers.length) {
            throw new ConflictException(
              `A cobranca anterior passou a ter resultado incerto: ${blockers.join(', ')}.`,
            );
          }
        }
        if (predecessor?.payloadFingerprint === fingerprint) {
          const authorization = await tx.manualChargeConversationAttemptEvent.findFirst({
            where: {
              attemptId: lockedAttempt.id,
              actorUserId,
              type: 'ATTEMPT_RECOVERED',
            },
            orderBy: { createdAt: 'desc' },
          });
          const metadata = this.manualChargeEventMetadata(authorization?.metadata);
          const expiresAt =
            typeof metadata?.authorizationExpiresAt === 'string'
              ? new Date(metadata.authorizationExpiresAt)
              : null;
          const authorized =
            metadata?.action === 'IDENTICAL_CHARGE_AUTHORIZED' &&
            metadata.predecessorFingerprint === fingerprint &&
            expiresAt !== null &&
            Number.isFinite(expiresAt.getTime()) &&
            expiresAt.getTime() > Date.now();
          if (!authorized) {
            throw new ConflictException(
              'A nova cobranca e equivalente a anterior. Confirme explicitamente a nova venda.',
            );
          }
          if (!predecessor.receivable) {
            throw new ConflictException(
              'A cobranca anterior nao esta disponivel para revalidacao.',
            );
          }
        }
      }

      const createdId = await this.createManualChargeRecord(
        tx,
        fullDto,
        actorUserId,
        lockedAttempt.idempotencyKey,
        description,
        dueDate,
      );
      if (lockedAttempt.receivableId && lockedAttempt.receivableId !== createdId) {
        throw new ConflictException('Tentativa vinculada a outra cobranca avulsa.');
      }
      if (!lockedAttempt.receivableId) {
        await tx.manualChargeConversationAttempt.update({
          where: { id: lockedAttempt.id },
          data: {
            operatorUserId: actorUserId,
            payloadFingerprint: fingerprint,
            receivableId: createdId,
            status: 'CHARGE_CREATED',
          },
        });
        await tx.manualChargeConversationAttemptEvent.create({
          data: {
            attemptId: lockedAttempt.id,
            actorUserId,
            type: 'CHARGE_BOUND',
            metadata: { receivableId: createdId, payloadFingerprint: fingerprint },
          },
        });
      }
      return createdId;
    });

    return this.loadPresentedManualCharge(receivableId);
  }

  async authorizeNextManualChargeConversationAttempt(
    attemptId: string,
    dto: AuthorizeNextManualChargeAttemptDto,
    actorUserId: string,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.manualChargeConversationAttempt.findUnique({
        where: { id: attemptId },
      });
      if (!current) throw new NotFoundException('Tentativa de cobranca avulsa nao encontrada.');
      if (!current.conversationId) {
        throw new ConflictException('Tentativa pertence a uma conversa removida e esta encerrada.');
      }
      await this.acquireManualChargeConversationLock(tx, current.conversationId);
      const locked = await tx.manualChargeConversationAttempt.findUniqueOrThrow({
        where: { id: attemptId },
        include: {
          receivable: {
            include: {
              paymentIntents: { orderBy: { createdAt: 'desc' } },
              messageDispatches: { orderBy: { createdAt: 'desc' } },
            },
          },
        },
      });
      if (locked.status !== 'CHARGE_CREATED' || !locked.receivable) {
        throw new ConflictException(
          'A cobranca atual precisa ser recuperada antes de iniciar outra.',
        );
      }

      const blockers = this.manualChargeNextAttemptBlockers(locked.receivable);
      if (blockers.length) {
        await tx.manualChargeConversationAttemptEvent.create({
          data: {
            attemptId: locked.id,
            actorUserId,
            type: 'NEXT_ATTEMPT_BLOCKED',
            metadata: { blockers, justification: dto.justification },
          },
        });
        return { blocked: blockers } as const;
      }

      await tx.manualChargeConversationAttempt.update({
        where: { id: locked.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });
      const next = await tx.manualChargeConversationAttempt.create({
        data: {
          operatorUserId: actorUserId,
          conversationId: locked.conversationId,
          predecessorId: locked.id,
          idempotencyKey: `chat-manual-charge:${randomUUID()}`,
        },
      });
      await tx.manualChargeConversationAttemptEvent.createMany({
        data: [
          {
            attemptId: locked.id,
            actorUserId,
            type: 'NEXT_ATTEMPT_AUTHORIZED',
            metadata: { nextAttemptId: next.id, justification: dto.justification },
          },
          {
            attemptId: next.id,
            actorUserId,
            type: 'ATTEMPT_CREATED',
            metadata: { predecessorAttemptId: locked.id },
          },
        ],
      });
      return { nextAttemptId: next.id } as const;
    });

    if ('blocked' in result) {
      throw new ConflictException(
        `A tentativa atual possui resultado incerto: ${result.blocked.join(', ')}.`,
      );
    }
    return this.loadPresentedManualChargeAttempt(result.nextAttemptId);
  }

  async discardManualChargeConversationDraft(
    attemptId: string,
    dto: DiscardManualChargeAttemptDto,
    actorUserId: string,
  ) {
    const nextAttemptId = await this.prisma.$transaction(async (tx) => {
      const current = await tx.manualChargeConversationAttempt.findUnique({
        where: { id: attemptId },
      });
      if (!current) throw new NotFoundException('Tentativa de cobranca avulsa nao encontrada.');
      if (!current.conversationId) {
        throw new ConflictException('Tentativa pertence a uma conversa removida e esta encerrada.');
      }
      await this.acquireManualChargeConversationLock(tx, current.conversationId);
      const locked = await tx.manualChargeConversationAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      });
      if (
        locked.status !== 'DRAFT' ||
        locked.receivableId !== null ||
        locked.payloadFingerprint !== null
      ) {
        throw new ConflictException(
          'Somente um rascunho comprovadamente anterior a criacao pode ser descartado.',
        );
      }

      await tx.manualChargeConversationAttempt.update({
        where: { id: locked.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });
      const next = await tx.manualChargeConversationAttempt.create({
        data: {
          operatorUserId: actorUserId,
          conversationId: locked.conversationId,
          predecessorId: locked.id,
          idempotencyKey: `chat-manual-charge:${randomUUID()}`,
        },
      });
      await tx.manualChargeConversationAttemptEvent.createMany({
        data: [
          {
            attemptId: locked.id,
            actorUserId,
            type: 'NEXT_ATTEMPT_AUTHORIZED',
            metadata: {
              action: 'DRAFT_DISCARDED',
              nextAttemptId: next.id,
              justification: dto.justification,
            },
          },
          {
            attemptId: next.id,
            actorUserId,
            type: 'ATTEMPT_CREATED',
            metadata: { predecessorAttemptId: locked.id, reason: 'DRAFT_DISCARDED' },
          },
        ],
      });
      return next.id;
    });

    return this.loadPresentedManualChargeAttempt(nextAttemptId);
  }

  async authorizeIdenticalManualChargeConversationAttempt(
    attemptId: string,
    dto: AuthorizeIdenticalManualChargeAttemptDto,
    actorUserId: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.manualChargeConversationAttempt.findUnique({
        where: { id: attemptId },
      });
      if (!current) throw new NotFoundException('Tentativa de cobranca avulsa nao encontrada.');
      if (!current.conversationId) {
        throw new ConflictException('Tentativa pertence a uma conversa removida e esta encerrada.');
      }
      await this.acquireManualChargeConversationLock(tx, current.conversationId);
      const locked = await tx.manualChargeConversationAttempt.findUniqueOrThrow({
        where: { id: attemptId },
        include: {
          predecessor: {
            include: {
              receivable: {
                include: {
                  paymentIntents: { orderBy: { createdAt: 'desc' } },
                  messageDispatches: { orderBy: { createdAt: 'desc' } },
                },
              },
            },
          },
        },
      });
      if (
        locked.status !== 'DRAFT' ||
        locked.receivableId !== null ||
        locked.payloadFingerprint !== null ||
        !locked.predecessor?.payloadFingerprint ||
        !locked.predecessor.receivable
      ) {
        throw new ConflictException('A tentativa nao aceita autorizacao de venda identica.');
      }
      const blockers = this.manualChargeNextAttemptBlockers(locked.predecessor.receivable);
      if (blockers.length) {
        throw new ConflictException(
          `A cobranca anterior possui resultado incerto: ${blockers.join(', ')}.`,
        );
      }
      const existingAuthorization = await tx.manualChargeConversationAttemptEvent.findFirst({
        where: {
          attemptId: locked.id,
          type: 'ATTEMPT_RECOVERED',
          metadata: { path: ['action'], equals: 'IDENTICAL_CHARGE_AUTHORIZED' },
        },
        orderBy: { createdAt: 'desc' },
      });
      const existingMetadata = this.manualChargeEventMetadata(existingAuthorization?.metadata);
      const existingExpiry =
        typeof existingMetadata?.authorizationExpiresAt === 'string'
          ? new Date(existingMetadata.authorizationExpiresAt)
          : null;
      if (
        existingAuthorization &&
        existingExpiry &&
        Number.isFinite(existingExpiry.getTime()) &&
        existingExpiry.getTime() > Date.now()
      ) {
        if (existingAuthorization.actorUserId !== actorUserId) {
          throw new ConflictException('Outra autorizacao de venda identica esta ativa.');
        }
        return;
      }
      const authorizationExpiresAt = new Date(
        Date.now() + identicalManualChargeAuthorizationMinutes * 60_000,
      );
      await tx.manualChargeConversationAttemptEvent.create({
        data: {
          attemptId: locked.id,
          actorUserId,
          type: 'ATTEMPT_RECOVERED',
          metadata: {
            action: 'IDENTICAL_CHARGE_AUTHORIZED',
            predecessorAttemptId: locked.predecessor.id,
            predecessorFingerprint: locked.predecessor.payloadFingerprint,
            authorizationExpiresAt: authorizationExpiresAt.toISOString(),
            justification: dto.justification,
          },
        },
      });
    });

    return { authorized: true, expiresInSeconds: identicalManualChargeAuthorizationMinutes * 60 };
  }

  async createReceivablePix(
    id: string,
    actorUserId: string | null,
    dto: CreateReceivablePixDto = {},
    authorization: { allowInternationalManual?: boolean; automatedBilling?: boolean } = {},
  ) {
    if (dto.provider === 'MERCADO_PAGO') {
      await this.paymentCredentials.ensureEligiblePixCreationProvider('MERCADO_PAGO');
    }

    try {
      const reservation = await this.prisma.$transaction(async (tx) => {
        await this.acquirePixCreationLocks(tx, [id]);

        const receivable = await tx.receivable.findUnique({
          where: { id },
          include: {
            client: true,
            clientReference: { include: { plan: true } },
            financialCategory: true,
            renewal: true,
            paymentTransaction: true,
            paymentIntents: {
              where: { status: { in: [...activePixStatuses] } },
              orderBy: { createdAt: 'desc' },
            },
          },
        });

        if (!receivable) {
          throw new NotFoundException('Conta a receber nao encontrada.');
        }

        if (receivable.status !== 'PENDENTE') {
          throw new ConflictException('Apenas contas pendentes podem gerar PIX.');
        }

        if (authorization.automatedBilling) {
          this.assertAutomatedBillingContext(receivable);
        }

        const activeIntent = await this.findActivePixForReceivables(tx, [receivable.id]);

        if (activeIntent) {
          return { created: false as const, intent: activeIntent };
        }

        const expiresAt = new Date(Date.now() + pixExpirationMinutes * 60 * 1000);
        const pixPayer = this.resolveReceivablePixPayer(
          receivable,
          authorization.allowInternationalManual === true ||
            authorization.automatedBilling === true,
        );
        const requestedProvider = await this.resolvePixProvider({
          explicitProvider: dto.provider,
          client: receivable.client,
        });
        const credentialAccess = await this.resolvePixCreationAccess(requestedProvider);
        const provider = credentialAccess.provider;
        const created = await tx.paymentIntent.create({
          data: {
            receivableId: receivable.id,
            provider,
            providerEnvironment: credentialAccess.environment,
            providerCredentialId: credentialAccess.credentialId,
            providerCredentialFingerprint: credentialAccess.credentialFingerprint,
            providerAccountIdHash: credentialAccess.accountIdHash,
            status: 'CREATED',
            remoteState: 'RESERVED',
            amount: receivable.amount,
            expiresAt,
          },
        });
        await this.createPixRemoteEvent(tx, {
          data: {
            paymentIntentId: created.id,
            type: 'RESERVED',
            provider,
            metadata: this.pixRemoteIdentityMetadata(credentialAccess),
          },
        });

        return {
          created: true as const,
          intent: created,
          provider,
          credentialAccess,
          receivable,
          pixPayer,
          expiresAt,
        };
      });

      if (!reservation.created) {
        if (reservation.intent.status === 'CREATED') {
          const resolved = await this.waitForPixReservation(reservation.intent.id);
          if (resolved) {
            return this.presentPaymentIntent(resolved);
          }
          throw new ConflictException(
            'Existe uma tentativa PIX com resultado remoto desconhecido. Reconcilie antes de tentar novamente.',
          );
        }
        return this.presentPaymentIntent(reservation.intent);
      }

      const payerEmail = dto.payerEmail ?? reservation.receivable.client?.email ?? undefined;
      await this.markPixRemoteDispatching(reservation.intent.id, reservation.provider);
      let providerPix: PaymentProviderPix;
      try {
        providerPix = await this.paymentProvider.createPix({
          provider: reservation.provider,
          credentialAccess: reservation.credentialAccess,
          receivableId: reservation.receivable.id,
          amount: reservation.receivable.amount,
          description: reservation.receivable.description,
          expiresAt: reservation.expiresAt,
          clientName: reservation.pixPayer.name,
          ...(payerEmail ? { payerEmail } : {}),
          ...(reservation.pixPayer.providerPhone
            ? { payerPhone: reservation.pixPayer.providerPhone }
            : {}),
          idempotencyKey: reservation.intent.id,
          externalReference: reservation.intent.id,
          notificationUrl: this.getPaymentNotificationUrl(),
        });
      } catch (error) {
        await this.markPixRemoteUncertain(reservation.intent.id, reservation.provider, error);
        throw error;
      }

      const intent = await this.prisma
        .$transaction(async (tx) => {
          const confirmed = await tx.paymentIntent.updateMany({
            where: {
              id: reservation.intent.id,
              status: 'CREATED',
              providerTransactionId: null,
              remoteState: { in: ['DISPATCHING', 'UNCERTAIN'] },
            },
            data: {
              provider: providerPix.provider,
              providerEnvironment: providerPix.providerEnvironment ?? null,
              providerCredentialId: providerPix.providerCredentialId ?? null,
              providerCredentialFingerprint: providerPix.providerCredentialFingerprint ?? null,
              providerAccountIdHash: providerPix.providerAccountIdHash ?? null,
              providerApplicationId: providerPix.providerApplicationId ?? null,
              providerTransactionId: this.normalizeCreatedProviderTransactionId(
                providerPix.providerTransactionId,
              ),
              providerExternalReference:
                providerPix.provider === 'MERCADO_PAGO'
                  ? (providerPix.externalReference ?? reservation.intent.id)
                  : null,
              externalStatus: providerPix.externalStatus,
              externalDepixId: providerPix.externalDepixId,
              blockchainTxId: providerPix.blockchainTxId,
              status: providerPix.status,
              amount: providerPix.amount,
              pixCopyPaste: providerPix.pixCopyPaste,
              qrCodeData: providerPix.qrCodeData,
              expiresAt: providerPix.expiresAt,
              lastSyncAt: new Date(),
              remoteState: 'CONFIRMED',
              remoteConfirmedAt: new Date(),
              remoteUncertainAt: null,
              remoteLastErrorCode: null,
              remoteLastErrorMessage: null,
            },
          });
          if (confirmed.count !== 1) {
            throw new PixLateResultError(
              'Resultado PIX recebido apos mudanca de estado; reconciliacao obrigatoria.',
              providerPix.providerTransactionId,
            );
          }
          const created = await tx.paymentIntent.findUniqueOrThrow({
            where: { id: reservation.intent.id },
          });
          await this.createPixRemoteEvent(tx, {
            data: {
              paymentIntentId: created.id,
              type: 'CONFIRMED',
              provider: created.provider,
              metadata: { providerTransactionId: created.providerTransactionId },
            },
          });

          await this.createReceivableAuditEvent(tx, {
            receivableId: reservation.receivable.id,
            paymentIntentId: created.id,
            eventType: 'PIX_CREATED',
            actorUserId,
            provider: created.provider,
            providerTransactionId: created.providerTransactionId,
            payerNameSnapshot:
              reservation.receivable.payerName ?? reservation.receivable.client?.name ?? null,
            payerPhoneMasked: this.maskPhone(
              reservation.receivable.payerPhoneNormalized ?? reservation.pixPayer.phoneNormalized,
            ),
            metadata: {
              paymentIntentId: created.id,
              amount: reservation.receivable.amount.toString(),
              purpose: reservation.receivable.purpose,
            },
          });

          if (reservation.receivable.clientId) {
            await tx.clientEvent.create({
              data: {
                clientId: reservation.receivable.clientId,
                type: 'PIX_PAYMENT_INTENT_CREATED',
                title:
                  reservation.receivable.purpose === 'MANUAL_CHARGE'
                    ? 'PIX de cobranca avulsa gerado.'
                    : 'PIX gerado.',
                description: `${this.formatCurrency(reservation.receivable.amount)} referente a ${reservation.receivable.description}.`,
                metadata: {
                  receivableId: reservation.receivable.id,
                  paymentIntentId: created.id,
                  provider: created.provider,
                  providerTransactionId: created.providerTransactionId,
                  purpose: reservation.receivable.purpose,
                },
                createdByUserId: actorUserId,
              },
            });
          }

          return created;
        })
        .catch(async (error) => {
          if (error instanceof PixLateResultError) {
            await this.recordPixLateResult(reservation.intent.id, reservation.provider, error);
          } else {
            await this.markPixRemoteUncertain(reservation.intent.id, reservation.provider, error);
          }
          throw error;
        });

      return this.presentPaymentIntent(intent);
    } catch (error) {
      if (this.isUniqueConstraint(error)) {
        const activeIntent = await this.prisma.paymentIntent.findFirst({
          where: { receivableId: id, status: { in: [...activePixStatuses] } },
          orderBy: { createdAt: 'desc' },
        });

        if (activeIntent) {
          if (activeIntent.status === 'CREATED') {
            const resolved = await this.waitForPixReservation(activeIntent.id);
            if (resolved) {
              return this.presentPaymentIntent(resolved);
            }
            throw new ConflictException(
              'Existe uma tentativa PIX com resultado remoto desconhecido. Reconcilie antes de tentar novamente.',
            );
          }
          return this.presentPaymentIntent(activeIntent);
        }

        throw new ConflictException('Ja existe um PIX ativo para esta conta a receber.');
      }

      throw error;
    }
  }

  async previewReceivablePixReplacement(id: string, dto: ReplaceReceivablePixPreviewDto) {
    const inspection = await this.inspectReceivableForPixReplacement(this.prisma, id);
    return this.presentPixReplacementPreview(inspection, dto.provider);
  }

  async replaceReceivablePix(
    id: string,
    dto: ReplaceReceivablePixDto,
    actorUserId: string,
    authorization: { allowInternationalManual?: boolean } = {},
  ) {
    try {
      const replacementReference =
        dto.idempotencyKey?.trim() || `pix-replace-${dto.expectedCurrentIntentId}-${dto.provider}`;
      const reservation = await this.prisma.$transaction(async (tx) => {
        await this.acquirePixCreationLocks(tx, [id]);

        const inspection = await this.inspectReceivableForPixReplacement(tx, id);

        if (!inspection.currentIntent) {
          throw new ConflictException('Nenhum PIX elegivel para substituicao.');
        }

        const { receivable, currentIntent } = inspection;
        const existingReservation = await tx.paymentIntent.findFirst({
          where: {
            receivableId: id,
            provider: dto.provider,
            providerExternalReference: replacementReference,
          },
        });
        if (existingReservation) {
          return { created: false as const, intent: existingReservation };
        }

        if (dto.idempotencyKey) {
          const existingPaymentIntentId =
            receivable.purpose === 'MANUAL_CHARGE'
              ? await this.findPaymentIntentIdByReceivableAuditEvent(
                  tx,
                  receivable.id,
                  'PIX_REPLACED',
                  'idempotencyKey',
                  dto.idempotencyKey,
                )
              : await this.findPaymentIntentIdByPixCreationEvent(
                  tx,
                  receivable.clientId!,
                  'idempotencyKey',
                  dto.idempotencyKey,
                );
          if (existingPaymentIntentId) {
            return {
              created: false as const,
              intent: await tx.paymentIntent.findUniqueOrThrow({
                where: { id: existingPaymentIntentId },
              }),
            };
          }
        }

        if (currentIntent.id !== dto.expectedCurrentIntentId) {
          throw new ConflictException('PIX atual mudou. Gere uma nova previa antes de substituir.');
        }

        this.throwPixReplacementBlockers(inspection.blockers);

        const credentialAccess = await this.resolvePixCreationAccess(dto.provider);

        const expiresAt = new Date(Date.now() + pixExpirationMinutes * 60 * 1000);
        const pixPayer = this.resolveReceivablePixPayer(
          receivable,
          authorization.allowInternationalManual === true,
        );
        const payerEmail = dto.payerEmail ?? receivable.client?.email ?? undefined;

        await tx.paymentIntent.update({
          where: { id: currentIntent.id },
          data: { status: 'SUPERSEDED' },
        });

        const reserved = await tx.paymentIntent.create({
          data: {
            receivableId: receivable.id,
            provider: dto.provider,
            providerEnvironment: credentialAccess.environment,
            providerCredentialId: credentialAccess.credentialId,
            providerCredentialFingerprint: credentialAccess.credentialFingerprint,
            providerAccountIdHash: credentialAccess.accountIdHash,
            providerExternalReference: replacementReference,
            status: 'CREATED',
            remoteState: 'RESERVED',
            amount: receivable.amount,
            expiresAt,
          },
        });
        await this.createPixRemoteEvent(tx, {
          data: {
            paymentIntentId: reserved.id,
            type: 'RESERVED',
            provider: credentialAccess.provider,
            metadata: this.pixRemoteIdentityMetadata(credentialAccess),
          },
        });

        return {
          created: true as const,
          intent: reserved,
          previousIntent: currentIntent,
          receivable,
          pixPayer,
          payerEmail,
          expiresAt,
          credentialAccess,
        };
      });

      if (!reservation.created) {
        if (reservation.intent.status === 'CREATED') {
          const resolved = await this.waitForPixReservation(reservation.intent.id);
          if (resolved) return this.presentPaymentIntent(resolved);
          throw new ConflictException(
            'Existe uma substituicao PIX com resultado remoto desconhecido. Reconcilie antes de tentar novamente.',
          );
        }
        return this.presentPaymentIntent(reservation.intent);
      }

      await this.markPixRemoteDispatching(reservation.intent.id, dto.provider);
      let providerPix: PaymentProviderPix;
      try {
        providerPix = await this.paymentProvider.createPix({
          provider: dto.provider,
          credentialAccess: reservation.credentialAccess,
          receivableId: reservation.receivable.id,
          amount: reservation.receivable.amount,
          description: reservation.receivable.description,
          expiresAt: reservation.expiresAt,
          clientName: reservation.pixPayer.name,
          ...(reservation.payerEmail ? { payerEmail: reservation.payerEmail } : {}),
          ...(reservation.pixPayer.providerPhone
            ? { payerPhone: reservation.pixPayer.providerPhone }
            : {}),
          idempotencyKey: reservation.intent.id,
          externalReference: replacementReference,
          notificationUrl: this.getPaymentNotificationUrl(),
        });
      } catch (error) {
        await this.markPixRemoteUncertain(reservation.intent.id, dto.provider, error);
        throw error;
      }

      const intent = await this.prisma
        .$transaction(async (tx) => {
          const confirmed = await tx.paymentIntent.updateMany({
            where: {
              id: reservation.intent.id,
              status: 'CREATED',
              providerTransactionId: null,
              remoteState: { in: ['DISPATCHING', 'UNCERTAIN'] },
            },
            data: {
              provider: providerPix.provider,
              providerEnvironment:
                providerPix.providerEnvironment ?? reservation.intent.providerEnvironment,
              providerCredentialId:
                providerPix.providerCredentialId ?? reservation.intent.providerCredentialId,
              providerCredentialFingerprint:
                providerPix.providerCredentialFingerprint ??
                reservation.intent.providerCredentialFingerprint,
              providerAccountIdHash:
                providerPix.providerAccountIdHash ?? reservation.intent.providerAccountIdHash,
              providerApplicationId: providerPix.providerApplicationId ?? null,
              providerTransactionId: this.normalizeCreatedProviderTransactionId(
                providerPix.providerTransactionId,
              ),
              providerExternalReference:
                providerPix.externalReference ?? reservation.intent.providerExternalReference,
              externalStatus: providerPix.externalStatus,
              externalDepixId: providerPix.externalDepixId,
              blockchainTxId: providerPix.blockchainTxId,
              status: providerPix.status,
              amount: providerPix.amount,
              pixCopyPaste: providerPix.pixCopyPaste,
              qrCodeData: providerPix.qrCodeData,
              expiresAt: providerPix.expiresAt,
              lastSyncAt: new Date(),
              remoteState: 'CONFIRMED',
              remoteConfirmedAt: new Date(),
              remoteUncertainAt: null,
              remoteLastErrorCode: null,
              remoteLastErrorMessage: null,
            },
          });
          if (confirmed.count !== 1) {
            throw new PixLateResultError(
              'Resultado da substituicao chegou apos mudanca de estado; reconciliacao obrigatoria.',
              providerPix.providerTransactionId,
            );
          }
          const created = await tx.paymentIntent.findUniqueOrThrow({
            where: { id: reservation.intent.id },
          });
          await this.createPixRemoteEvent(tx, {
            data: {
              paymentIntentId: created.id,
              type: 'CONFIRMED',
              provider: created.provider,
              metadata: { providerTransactionId: created.providerTransactionId },
            },
          });

          await this.createReceivableAuditEvent(tx, {
            receivableId: reservation.receivable.id,
            paymentIntentId: created.id,
            eventType: 'PIX_REPLACED',
            actorUserId,
            provider: created.provider,
            providerTransactionId: created.providerTransactionId,
            payerNameSnapshot:
              reservation.receivable.payerName ?? reservation.receivable.client?.name ?? null,
            payerPhoneMasked: this.maskPhone(
              reservation.receivable.payerPhoneNormalized ?? reservation.pixPayer.phoneNormalized,
            ),
            metadata: {
              paymentIntentId: created.id,
              previousPaymentIntentId: reservation.previousIntent.id,
              previousProvider: reservation.previousIntent.provider,
              previousProviderTransactionId: reservation.previousIntent.providerTransactionId,
              replacement: true,
              idempotencyKey: dto.idempotencyKey ?? null,
            },
          });

          if (reservation.receivable.clientId) {
            await tx.clientEvent.create({
              data: {
                clientId: reservation.receivable.clientId,
                type: 'PIX_PAYMENT_INTENT_CREATED',
                title: 'Novo PIX gerado para substituir tentativa anterior.',
                description:
                  dto.reason?.trim() ||
                  'Operador gerou nova tentativa de PIX sem cancelar a transacao anterior no provider.',
                metadata: {
                  receivableId: reservation.receivable.id,
                  previousPaymentIntentId: reservation.previousIntent.id,
                  previousProvider: reservation.previousIntent.provider,
                  previousProviderTransactionId: reservation.previousIntent.providerTransactionId,
                  paymentIntentId: created.id,
                  provider: created.provider,
                  providerTransactionId: created.providerTransactionId,
                  replacement: true,
                  idempotencyKey: dto.idempotencyKey ?? null,
                  purpose: reservation.receivable.purpose,
                },
                createdByUserId: actorUserId,
              },
            });
          }

          return created;
        })
        .catch(async (error) => {
          if (error instanceof PixLateResultError) {
            await this.recordPixLateResult(reservation.intent.id, dto.provider, error);
          } else {
            await this.markPixRemoteUncertain(reservation.intent.id, dto.provider, error);
          }
          throw error;
        });

      return this.presentPaymentIntent(intent);
    } catch (error) {
      if (this.isUniqueConstraint(error)) {
        const activeIntent = await this.prisma.paymentIntent.findFirst({
          where: { receivableId: id, status: { in: [...activePixStatuses] } },
          orderBy: { createdAt: 'desc' },
        });
        if (activeIntent?.status === 'CREATED') {
          const resolved = await this.waitForPixReservation(activeIntent.id);
          if (resolved) return this.presentPaymentIntent(resolved);
          throw new ConflictException(
            'Existe uma substituicao PIX com resultado remoto desconhecido. Reconcilie antes de tentar novamente.',
          );
        }
        if (activeIntent) return this.presentPaymentIntent(activeIntent);
        throw new ConflictException('Ja existe um PIX ativo para esta conta a receber.');
      }

      throw error;
    }
  }

  async previewReceivablePixReplacementRecovery(
    id: string,
    dto: RecoverReceivablePixReplacementPreviewDto,
  ) {
    const providerTransactionId = this.normalizeExternalTransactionId(dto.providerTransactionId);
    const inspection = await this.inspectReceivableForPixReplacement(this.prisma, id);

    if (inspection.blockers.length > 0 || !inspection.currentIntent) {
      return this.presentPixReplacementRecoveryPreview({
        inspection,
        provider: dto.provider,
        providerTransactionId,
        transaction: null,
        blockers: inspection.blockers,
      });
    }

    const existing = await this.prisma.paymentIntent.findFirst({
      where: { provider: dto.provider, providerTransactionId },
    });
    const transaction = existing
      ? null
      : await this.fetchProviderTransaction(dto.provider, providerTransactionId);
    const blockers = await this.validateProviderTransactionForReplacementRecovery(
      inspection.receivable,
      inspection.currentIntent,
      dto.provider,
      providerTransactionId,
      transaction,
      Boolean(existing),
    );

    return this.presentPixReplacementRecoveryPreview({
      inspection,
      provider: dto.provider,
      providerTransactionId,
      transaction,
      blockers,
    });
  }

  async recoverReceivablePixReplacement(
    id: string,
    dto: RecoverReceivablePixReplacementDto,
    actorUserId: string,
  ) {
    const providerTransactionId = this.normalizeExternalTransactionId(dto.providerTransactionId);
    const recovery = await this.prisma.$transaction(async (tx) => {
      await this.acquirePixCreationLocks(tx, [id]);

      const existing = await tx.paymentIntent.findFirst({
        where: { provider: dto.provider, providerTransactionId },
      });

      if (existing) {
        if (existing.receivableId !== id) {
          throw new ConflictException('Ja existe intencao local para esta transacao do provider.');
        }

        return { intent: existing, providerTransaction: null };
      }

      const inspection = await this.inspectReceivableForPixReplacement(tx, id);

      if (!inspection.currentIntent) {
        throw new ConflictException('Nenhum PIX elegivel para recuperacao de substituicao.');
      }

      if (inspection.currentIntent.id !== dto.expectedCurrentIntentId) {
        throw new ConflictException('PIX atual mudou. Gere uma nova previa antes de recuperar.');
      }

      this.throwPixReplacementBlockers(inspection.blockers);

      const providerTransaction = await this.fetchProviderTransaction(
        dto.provider,
        providerTransactionId,
      );
      const recoveryBlockers = await this.validateProviderTransactionForReplacementRecovery(
        inspection.receivable,
        inspection.currentIntent,
        dto.provider,
        providerTransactionId,
        providerTransaction,
        false,
      );
      this.throwPixReplacementBlockers(recoveryBlockers);

      await tx.paymentIntent.update({
        where: { id: inspection.currentIntent.id },
        data: { status: 'SUPERSEDED' },
      });

      const created = await tx.paymentIntent.create({
        data: {
          receivableId: id,
          provider: dto.provider,
          providerEnvironment: providerTransaction.environment ?? null,
          providerCredentialId: providerTransaction.providerCredentialId ?? null,
          providerCredentialFingerprint: providerTransaction.providerCredentialFingerprint ?? null,
          providerAccountIdHash: providerTransaction.providerAccountIdHash ?? null,
          providerApplicationId: providerTransaction.providerApplicationId ?? null,
          providerTransactionId,
          providerExternalReference: providerTransaction.externalReference ?? null,
          externalStatus: providerTransaction.externalStatus,
          externalDepixId: providerTransaction.externalDepixId,
          blockchainTxId: providerTransaction.blockchainTxId,
          status:
            providerTransaction.status === 'PAID' ? 'WAITING_PAYMENT' : providerTransaction.status,
          amount: inspection.receivable.amount,
          pixCopyPaste: providerTransaction.pixCopyPaste,
          qrCodeData: providerTransaction.qrCodeData,
          expiresAt: providerTransaction.expiresAt,
          lastSyncAt: new Date(),
          paidAt: null,
          failureCode: providerTransaction.failureCode,
          failureMessage: providerTransaction.failureMessage,
        },
      });

      await tx.clientEvent.create({
        data: {
          clientId: inspection.receivable.clientId!,
          type: 'PIX_PAYMENT_INTENT_CREATED',
          title: 'PIX de substituicao recuperado.',
          description:
            dto.reason?.trim() ||
            'Operador recuperou PIX criado no provider durante substituicao que falhou localmente.',
          metadata: {
            receivableId: id,
            previousPaymentIntentId: inspection.currentIntent.id,
            previousProvider: inspection.currentIntent.provider,
            previousProviderTransactionId: inspection.currentIntent.providerTransactionId,
            paymentIntentId: created.id,
            provider: created.provider,
            providerTransactionId: created.providerTransactionId,
            replacement: true,
            replacementRecovery: true,
            idempotencyKey: dto.idempotencyKey ?? null,
          },
          createdByUserId: actorUserId,
        },
      });

      return { intent: created, providerTransaction };
    });

    if (recovery.providerTransaction?.status === 'PAID' && recovery.intent.status !== 'PAID') {
      return this.applyProviderStatus(
        recovery.intent.id,
        recovery.providerTransaction,
        actorUserId,
      );
    }

    return this.presentPaymentIntent(recovery.intent);
  }

  async createReceivablesPix(
    dto: CreateReceivablesPixDto,
    actorUserId: string | null,
    authorization: { allowInternationalManual?: boolean; automatedBilling?: boolean } = {},
  ) {
    this.assertMercadoPagoGroupPhase(dto.provider);
    const receivableIds = this.uniqueReceivableIds(dto.receivableIds);

    try {
      const reservation = await this.prisma.$transaction(async (tx) => {
        await this.acquirePixCreationLocks(tx, receivableIds);

        const receivables = await this.findGroupedPaymentReceivables(tx, receivableIds);
        if (authorization.automatedBilling) {
          receivables.forEach((receivable) => this.assertAutomatedBillingContext(receivable));
        }
        await this.ensureNoActivePixForReceivables(tx, receivableIds);

        const client = receivables[0]!.client;
        if (!client) {
          throw new ConflictException('Contas agrupadas exigem cliente cadastrado.');
        }
        const operationalPayerPhone = this.requireFinancialPhone(
          client,
          authorization.allowInternationalManual === true ||
            authorization.automatedBilling === true,
        );
        const providerPayerPhone = this.providerPayerPhone(client, operationalPayerPhone);
        const totalAmount = this.sumReceivables(receivables);
        const description = this.buildPaymentGroupDescription(receivables);
        const expiresAt = new Date(Date.now() + pixExpirationMinutes * 60 * 1000);
        const requestedProvider = await this.resolvePixProvider({
          explicitProvider: dto.provider,
          client,
        });
        const credentialAccess = await this.resolvePixCreationAccess(requestedProvider);
        const provider = credentialAccess.provider;
        this.assertMercadoPagoGroupPhase(provider);

        const paymentGroup = await tx.paymentGroup.create({
          data: {
            clientId: client.id,
            status: 'CREATED',
            totalAmount,
            createdByUserId: actorUserId,
            items: {
              create: receivables.map((receivable) => ({
                receivableId: receivable.id,
                amount: receivable.amount,
              })),
            },
          },
        });

        const created = await tx.paymentIntent.create({
          data: {
            paymentGroupId: paymentGroup.id,
            provider,
            providerEnvironment: credentialAccess.environment,
            providerCredentialId: credentialAccess.credentialId,
            providerCredentialFingerprint: credentialAccess.credentialFingerprint,
            providerAccountIdHash: credentialAccess.accountIdHash,
            status: 'CREATED',
            remoteState: 'RESERVED',
            amount: totalAmount,
            expiresAt,
          },
        });
        await this.createPixRemoteEvent(tx, {
          data: {
            paymentIntentId: created.id,
            type: 'RESERVED',
            provider,
            metadata: this.pixRemoteIdentityMetadata(credentialAccess),
          },
        });

        return {
          intent: created,
          paymentGroup,
          provider,
          credentialAccess,
          totalAmount,
          description,
          expiresAt,
          client,
          operationalPayerPhone,
          providerPayerPhone,
        };
      });

      await this.markPixRemoteDispatching(reservation.intent.id, reservation.provider);
      let providerPix: PaymentProviderPix;
      try {
        providerPix = await this.paymentProvider.createPix({
          provider: reservation.provider,
          credentialAccess: reservation.credentialAccess,
          receivableId: reservation.paymentGroup.id,
          amount: reservation.totalAmount,
          description: reservation.description,
          expiresAt: reservation.expiresAt,
          clientName: reservation.client.name,
          ...(reservation.providerPayerPhone ? { payerPhone: reservation.providerPayerPhone } : {}),
          idempotencyKey: reservation.intent.id,
          externalReference: reservation.intent.id,
          notificationUrl: this.getPaymentNotificationUrl(),
        });
      } catch (error) {
        await this.markPixRemoteUncertain(reservation.intent.id, reservation.provider, error);
        throw error;
      }

      const intent = await this.prisma
        .$transaction(async (tx) => {
          const confirmed = await tx.paymentIntent.updateMany({
            where: {
              id: reservation.intent.id,
              status: 'CREATED',
              providerTransactionId: null,
              remoteState: { in: ['DISPATCHING', 'UNCERTAIN'] },
            },
            data: {
              provider: providerPix.provider,
              providerEnvironment:
                providerPix.providerEnvironment ?? reservation.intent.providerEnvironment,
              providerCredentialId:
                providerPix.providerCredentialId ?? reservation.intent.providerCredentialId,
              providerCredentialFingerprint:
                providerPix.providerCredentialFingerprint ??
                reservation.intent.providerCredentialFingerprint,
              providerAccountIdHash:
                providerPix.providerAccountIdHash ?? reservation.intent.providerAccountIdHash,
              providerApplicationId: providerPix.providerApplicationId ?? null,
              providerTransactionId: this.normalizeCreatedProviderTransactionId(
                providerPix.providerTransactionId,
              ),
              externalStatus: providerPix.externalStatus,
              externalDepixId: providerPix.externalDepixId,
              blockchainTxId: providerPix.blockchainTxId,
              status: providerPix.status,
              amount: providerPix.amount,
              pixCopyPaste: providerPix.pixCopyPaste,
              qrCodeData: providerPix.qrCodeData,
              expiresAt: providerPix.expiresAt,
              lastSyncAt: new Date(),
              remoteState: 'CONFIRMED',
              remoteConfirmedAt: new Date(),
              remoteUncertainAt: null,
              remoteLastErrorCode: null,
              remoteLastErrorMessage: null,
            },
          });
          if (confirmed.count !== 1) {
            throw new PixLateResultError(
              'Resultado PIX agrupado recebido apos mudanca de estado; reconciliacao obrigatoria.',
              providerPix.providerTransactionId,
            );
          }
          const created = await tx.paymentIntent.findUniqueOrThrow({
            where: { id: reservation.intent.id },
          });
          await this.createPixRemoteEvent(tx, {
            data: {
              paymentIntentId: created.id,
              type: 'CONFIRMED',
              provider: created.provider,
              metadata: { providerTransactionId: created.providerTransactionId },
            },
          });

          await tx.paymentGroup.update({
            where: { id: reservation.paymentGroup.id },
            data: { status: this.paymentGroupStatusFromIntent(providerPix.status) },
          });

          await tx.clientEvent.create({
            data: {
              clientId: reservation.client.id,
              type: 'PIX_PAYMENT_INTENT_CREATED',
              title: 'PIX agrupado gerado.',
              description: `${this.formatCurrency(reservation.totalAmount)} referente a ${receivableIds.length} contas a receber.`,
              metadata: {
                paymentGroupId: reservation.paymentGroup.id,
                paymentIntentId: created.id,
                receivableIds,
                amount: reservation.totalAmount.toString(),
                provider: created.provider,
                providerTransactionId: created.providerTransactionId,
              },
              createdByUserId: actorUserId,
            },
          });

          return created;
        })
        .catch(async (error) => {
          if (error instanceof PixLateResultError) {
            await this.recordPixLateResult(reservation.intent.id, reservation.provider, error);
          } else {
            await this.markPixRemoteUncertain(reservation.intent.id, reservation.provider, error);
          }
          throw error;
        });

      return this.presentPaymentIntent(intent);
    } catch (error) {
      if (this.isUniqueConstraint(error)) {
        throw new ConflictException('Ja existe um PIX ativo ou conflito para este agrupamento.');
      }

      throw error;
    }
  }

  async createReceivablePixForAutomatedBilling(id: string) {
    return this.createReceivablePix(id, null, {}, { automatedBilling: true });
  }

  async createReceivablesPixForAutomatedBilling(receivableIds: string[]) {
    const uniqueIds = this.uniqueReceivableIds(receivableIds);
    const activeIntent = await this.prisma.$transaction(async (tx) => {
      await this.acquirePixCreationLocks(tx, uniqueIds);
      return this.findActivePixForReceivables(tx, uniqueIds);
    });

    if (activeIntent) {
      const groupedIds = activeIntent.paymentGroup?.items.map((item) => item.receivableId) ?? [];
      const sortedUniqueIds = [...uniqueIds].sort();
      const exactGroup =
        !activeIntent.receivableId &&
        groupedIds.length === sortedUniqueIds.length &&
        [...groupedIds].sort().every((id, index) => id === sortedUniqueIds[index]);
      if (!exactGroup) {
        throw new ConflictException(
          'Existe PIX ativo incompativel com o agrupamento da cobranca automatica.',
        );
      }
      if (activeIntent.status === 'CREATED') {
        const resolved = await this.waitForPixReservation(activeIntent.id);
        if (resolved) return this.presentPaymentIntent(resolved);
        throw new ConflictException(
          'Existe uma tentativa PIX com resultado remoto desconhecido. Reconcilie antes de tentar novamente.',
        );
      }
      return this.presentPaymentIntent(activeIntent);
    }

    return this.createReceivablesPix({ receivableIds: uniqueIds }, null, {
      automatedBilling: true,
    });
  }

  async replaceReceivablesPix(
    dto: ReplaceReceivablesPixDto,
    actorUserId: string,
    authorization: { allowInternationalManual?: boolean } = {},
  ) {
    this.assertMercadoPagoGroupPhase(dto.provider);
    const receivableIds = this.uniqueReceivableIds(dto.receivableIds);

    try {
      const reservation = await this.prisma.$transaction(async (tx) => {
        await this.acquirePixCreationLocks(tx, receivableIds);

        const receivables = await this.findGroupedPaymentReceivables(tx, receivableIds);
        const client = receivables[0]!.client;
        if (!client) {
          throw new ConflictException('Contas agrupadas exigem cliente cadastrado.');
        }

        if (dto.idempotencyKey) {
          const existingPaymentIntentId = await this.findPaymentIntentIdByPixCreationEvent(
            tx,
            client.id,
            'idempotencyKey',
            dto.idempotencyKey,
          );
          if (existingPaymentIntentId) {
            return {
              created: false as const,
              intent: await tx.paymentIntent.findUniqueOrThrow({
                where: { id: existingPaymentIntentId },
              }),
            };
          }
        }

        const currentIntent = await this.findActivePixForReceivables(tx, receivableIds);
        const activeIndividualIntent = await this.findActiveIndividualPixForReceivables(
          tx,
          receivableIds,
        );

        if (!currentIntent) {
          throw new ConflictException('Nenhum PIX agrupado ativo elegivel para substituicao.');
        }

        if (activeIndividualIntent || currentIntent.receivableId) {
          throw new ConflictException(
            'Existe PIX individual ativo para uma das contas selecionadas. Substituicao agrupada bloqueada.',
          );
        }

        if (!currentIntent.paymentGroupId || !currentIntent.paymentGroup) {
          throw new ConflictException('Nenhum PIX agrupado ativo elegivel para substituicao.');
        }

        const selected = [...receivableIds].sort();
        const grouped = currentIntent.paymentGroup.items.map((item) => item.receivableId).sort();
        const matchesSelectedGroup =
          selected.length === grouped.length &&
          selected.every((id, index) => id === grouped[index]);

        if (!matchesSelectedGroup) {
          throw new ConflictException(
            'PIX agrupado ativo nao corresponde exatamente ao conjunto selecionado.',
          );
        }

        if (currentIntent.id !== dto.expectedCurrentIntentId) {
          throw new ConflictException(
            'PIX agrupado atual mudou. Abra novamente antes de substituir.',
          );
        }

        if (currentIntent.status !== 'WAITING_PAYMENT') {
          throw new ConflictException(
            'Apenas PIX agrupado com status WAITING_PAYMENT pode ser substituido.',
          );
        }

        const totalAmount = this.sumReceivables(receivables);
        const description = this.buildPaymentGroupDescription(receivables);
        const expiresAt = new Date(Date.now() + pixExpirationMinutes * 60 * 1000);
        const operationalPayerPhone = this.requireFinancialPhone(
          client,
          authorization.allowInternationalManual === true,
        );
        const providerPayerPhone = this.providerPayerPhone(client, operationalPayerPhone);
        const credentialAccess = await this.resolvePixCreationAccess(dto.provider);

        await tx.paymentIntent.update({
          where: { id: currentIntent.id },
          data: { status: 'SUPERSEDED' },
        });

        const created = await tx.paymentIntent.create({
          data: {
            paymentGroupId: currentIntent.paymentGroupId,
            provider: credentialAccess.provider,
            providerEnvironment: credentialAccess.environment,
            providerCredentialId: credentialAccess.credentialId,
            providerCredentialFingerprint: credentialAccess.credentialFingerprint,
            providerAccountIdHash: credentialAccess.accountIdHash,
            status: 'CREATED',
            remoteState: 'RESERVED',
            amount: totalAmount,
            expiresAt,
          },
        });
        await this.createPixRemoteEvent(tx, {
          data: {
            paymentIntentId: created.id,
            type: 'RESERVED',
            provider: credentialAccess.provider,
            metadata: this.pixRemoteIdentityMetadata(credentialAccess),
          },
        });

        return {
          created: true as const,
          intent: created,
          previousIntent: currentIntent,
          paymentGroupId: currentIntent.paymentGroupId,
          client,
          totalAmount,
          description,
          expiresAt,
          providerPayerPhone,
          credentialAccess,
        };
      });

      if (!reservation.created) return this.presentPaymentIntent(reservation.intent);

      await this.markPixRemoteDispatching(
        reservation.intent.id,
        reservation.credentialAccess.provider,
      );
      let providerPix: PaymentProviderPix;
      try {
        providerPix = await this.paymentProvider.createPix({
          provider: reservation.credentialAccess.provider,
          credentialAccess: reservation.credentialAccess,
          receivableId: reservation.paymentGroupId,
          amount: reservation.totalAmount,
          description: reservation.description,
          expiresAt: reservation.expiresAt,
          clientName: reservation.client.name,
          ...(reservation.providerPayerPhone ? { payerPhone: reservation.providerPayerPhone } : {}),
          idempotencyKey: reservation.intent.id,
          externalReference: reservation.intent.id,
          notificationUrl: this.getPaymentNotificationUrl(),
        });
      } catch (error) {
        await this.markPixRemoteUncertain(
          reservation.intent.id,
          reservation.credentialAccess.provider,
          error,
        );
        throw error;
      }

      const intent = await this.prisma
        .$transaction(async (tx) => {
          const confirmed = await tx.paymentIntent.updateMany({
            where: {
              id: reservation.intent.id,
              status: 'CREATED',
              providerTransactionId: null,
              remoteState: { in: ['DISPATCHING', 'UNCERTAIN'] },
            },
            data: {
              provider: providerPix.provider,
              providerEnvironment:
                providerPix.providerEnvironment ?? reservation.intent.providerEnvironment,
              providerCredentialId:
                providerPix.providerCredentialId ?? reservation.intent.providerCredentialId,
              providerCredentialFingerprint:
                providerPix.providerCredentialFingerprint ??
                reservation.intent.providerCredentialFingerprint,
              providerAccountIdHash:
                providerPix.providerAccountIdHash ?? reservation.intent.providerAccountIdHash,
              providerApplicationId: providerPix.providerApplicationId ?? null,
              providerTransactionId: this.normalizeCreatedProviderTransactionId(
                providerPix.providerTransactionId,
              ),
              providerExternalReference: providerPix.externalReference ?? reservation.intent.id,
              externalStatus: providerPix.externalStatus,
              externalDepixId: providerPix.externalDepixId,
              blockchainTxId: providerPix.blockchainTxId,
              status: providerPix.status,
              amount: providerPix.amount,
              pixCopyPaste: providerPix.pixCopyPaste,
              qrCodeData: providerPix.qrCodeData,
              expiresAt: providerPix.expiresAt,
              lastSyncAt: new Date(),
              remoteState: 'CONFIRMED',
              remoteConfirmedAt: new Date(),
              remoteUncertainAt: null,
              remoteLastErrorCode: null,
              remoteLastErrorMessage: null,
            },
          });
          if (confirmed.count !== 1) {
            throw new PixLateResultError(
              'Resultado da substituicao agrupada chegou apos mudanca de estado; reconciliacao obrigatoria.',
              providerPix.providerTransactionId,
            );
          }

          const created = await tx.paymentIntent.findUniqueOrThrow({
            where: { id: reservation.intent.id },
          });
          await this.createPixRemoteEvent(tx, {
            data: {
              paymentIntentId: created.id,
              type: 'CONFIRMED',
              provider: created.provider,
              metadata: { providerTransactionId: created.providerTransactionId },
            },
          });
          await tx.paymentGroup.update({
            where: { id: reservation.paymentGroupId },
            data: { status: this.paymentGroupStatusFromIntent(created.status) },
          });
          await tx.clientEvent.create({
            data: {
              clientId: reservation.client.id,
              type: 'PIX_PAYMENT_INTENT_CREATED',
              title: 'Novo PIX agrupado gerado para substituir tentativa anterior.',
              description:
                dto.reason?.trim() ||
                'Operador gerou nova tentativa de PIX agrupado sem cancelar a transacao anterior no provider.',
              metadata: {
                paymentGroupId: reservation.paymentGroupId,
                receivableIds,
                previousPaymentIntentId: reservation.previousIntent.id,
                previousProvider: reservation.previousIntent.provider,
                previousProviderTransactionId: reservation.previousIntent.providerTransactionId,
                paymentIntentId: created.id,
                provider: created.provider,
                providerTransactionId: created.providerTransactionId,
                amount: reservation.totalAmount.toString(),
                replacement: true,
                groupedReplacement: true,
                idempotencyKey: dto.idempotencyKey ?? null,
              },
              createdByUserId: actorUserId,
            },
          });
          return created;
        })
        .catch(async (error) => {
          if (error instanceof PixLateResultError) {
            await this.recordPixLateResult(
              reservation.intent.id,
              reservation.credentialAccess.provider,
              error,
            );
          } else {
            await this.markPixRemoteUncertain(
              reservation.intent.id,
              reservation.credentialAccess.provider,
              error,
            );
          }
          throw error;
        });

      return this.presentPaymentIntent(intent);
    } catch (error) {
      if (this.isUniqueConstraint(error)) {
        throw new ConflictException('Ja existe um PIX ativo ou conflito para este agrupamento.');
      }

      throw error;
    }
  }

  async payReceivables(dto: PayReceivablesDto, actorUserId: string) {
    const receivableIds = this.uniqueReceivableIds(dto.receivableIds);
    const paymentDate = parseBusinessDate(dto.paymentDate);

    const result = await this.prisma.$transaction(async (tx) => {
      await this.referralsService?.lockOperationalFence?.(tx);
      const receivables = await this.findGroupedPaymentReceivables(tx, receivableIds);
      const totalAmount = this.sumReceivables(receivables);

      const paymentGroup = await tx.paymentGroup.create({
        data: {
          clientId: receivables[0]!.clientId!,
          status: 'PAID',
          totalAmount,
          paidAt: paymentDate,
          createdByUserId: actorUserId,
          items: {
            create: receivables.map((receivable) => ({
              receivableId: receivable.id,
              amount: receivable.amount,
            })),
          },
        },
      });

      const transactions = [];

      for (const receivable of receivables) {
        const category = dto.categoryId
          ? await this.ensureActiveCategory(tx, dto.categoryId, 'ENTRADA')
          : await this.ensureReceivablePaymentCategory(tx, receivable.purpose);
        const createdTransaction = await tx.financialTransaction.create({
          data: {
            type: 'ENTRADA',
            origin: 'RECEIVABLE_PAYMENT',
            categoryId: category.id,
            clientId: receivable.clientId!,
            clientReferenceId: receivable.clientReferenceId!,
            receivableId: receivable.id,
            paymentGroupId: paymentGroup.id,
            description: `Recebimento agrupado: ${receivable.description}`,
            amount: receivable.amount,
            transactionDate: paymentDate,
            notes: this.optionalTrim(dto.notes),
            createdByUserId: actorUserId,
          },
        });
        transactions.push(createdTransaction);

        await tx.receivable.update({
          where: { id: receivable.id },
          data: { status: 'PAGO', paidAt: paymentDate },
        });

        await tx.clientEvent.create({
          data: {
            clientId: receivable.clientId!,
            type: 'PAYMENT_REGISTERED',
            title: 'Pagamento agrupado registrado.',
            description: `${this.formatCurrency(receivable.amount)} recebido referente a ${receivable.description}.`,
            metadata: {
              paymentGroupId: paymentGroup.id,
              receivableId: receivable.id,
              financialTransactionId: createdTransaction.id,
              amount: receivable.amount.toString(),
              paymentDate: formatBusinessDate(paymentDate),
            },
            createdByUserId: actorUserId,
          },
        });

        await this.processPaidReceivableCycle(tx, receivable.id, actorUserId, {
          receivableWasPending: true,
        });
      }

      await tx.clientEvent.create({
        data: {
          clientId: paymentGroup.clientId,
          type: 'PAYMENT_REGISTERED',
          title: 'Pagamento agrupado confirmado.',
          description: `${receivables.length} contas quitadas. Total: ${this.formatCurrency(totalAmount)}.`,
          metadata: {
            paymentGroupId: paymentGroup.id,
            receivableIds,
            amount: totalAmount.toString(),
            paymentDate: formatBusinessDate(paymentDate),
          },
          createdByUserId: actorUserId,
        },
      });

      return { paymentGroup, transactions };
    });

    return {
      id: result.paymentGroup.id,
      clientId: result.paymentGroup.clientId,
      status: result.paymentGroup.status,
      totalAmount: result.paymentGroup.totalAmount.toFixed(2),
      paidAt: result.paymentGroup.paidAt ? formatBusinessDate(result.paymentGroup.paidAt) : null,
      receivableIds,
      transactionIds: result.transactions.map((transaction) => transaction.id),
      createdAt: result.paymentGroup.createdAt.toISOString(),
      updatedAt: result.paymentGroup.updatedAt.toISOString(),
    };
  }

  async listPaymentIntents(receivableId: string) {
    await this.ensureReceivableExists(receivableId);
    const intents = await this.prisma.paymentIntent.findMany({
      where: { receivableId },
      include: { automaticRecoveryJob: true },
      orderBy: { createdAt: 'desc' },
    });

    return intents.map((intent) => this.presentPaymentIntent(intent));
  }

  async resolvePaymentIntentPixCopy(id: string) {
    const intent = await this.prisma.paymentIntent.findUnique({ where: { id } });

    if (!intent || !this.hasCrmPaymentIntentScope(intent)) {
      throw new NotFoundException('Intencao de pagamento nao encontrada.');
    }

    const isExpired = this.isPaymentIntentPixExpired(intent);
    const available = Boolean(
      intent.status === 'WAITING_PAYMENT' && intent.pixCopyPaste && !isExpired,
    );

    return {
      available,
      pixCopyPaste: available ? intent.pixCopyPaste : null,
      status: intent.status,
      ...(intent.remoteState && intent.remoteState !== 'CONFIRMED'
        ? {
            remoteState: intent.remoteState,
            confirmationPending:
              intent.remoteState === 'RESERVED' || intent.remoteState === 'DISPATCHING',
            resultUncertain: intent.remoteState === 'UNCERTAIN',
          }
        : {}),
      expiresAt: intent.expiresAt?.toISOString() ?? null,
      isExpired,
    };
  }

  async previewReceivablePixReconciliation(
    receivableId: string,
    dto: ReconcileReceivablePixPreviewDto,
  ) {
    const providerTransactionId = this.normalizeExternalTransactionId(dto.providerTransactionId);
    const local = await this.inspectReceivableForPixReconciliation(
      this.prisma,
      receivableId,
      dto.provider,
      providerTransactionId,
    );

    if (local.blockers.length > 0) {
      return this.presentPixReconciliationPreview({
        receivable: local.receivable,
        provider: dto.provider,
        providerTransactionId,
        transaction: null,
        blockers: local.blockers,
      });
    }

    const transaction = await this.fetchProviderTransaction(dto.provider, providerTransactionId);
    const credentialIdentity = local.unknownReservation
      ? await this.resolvePixRecoveryCredentialIdentity(dto.provider)
      : null;
    const blockers = this.validateProviderTransactionForReconciliation(
      local.receivable,
      dto.provider,
      providerTransactionId,
      transaction,
      local.unknownReservation,
      credentialIdentity,
    );

    return this.presentPixReconciliationPreview({
      receivable: local.receivable,
      provider: dto.provider,
      providerTransactionId,
      transaction,
      blockers,
    });
  }

  async reconcileReceivablePix(
    receivableId: string,
    dto: ReconcileReceivablePixDto,
    actorUserId: string,
  ) {
    const providerTransactionId = this.normalizeExternalTransactionId(dto.providerTransactionId);
    const providerTransaction = await this.fetchProviderTransaction(
      dto.provider,
      providerTransactionId,
    );
    const intent = await this.prisma.$transaction(async (tx) => {
      await this.acquirePixCreationLocks(tx, [receivableId]);

      const existing = await tx.paymentIntent.findFirst({
        where: { provider: dto.provider, providerTransactionId },
      });

      if (existing) {
        return existing;
      }

      const local = await this.inspectReceivableForPixReconciliation(
        tx,
        receivableId,
        dto.provider,
        providerTransactionId,
      );
      this.throwPixReconciliationBlockers(local.blockers);

      const credentialIdentity = local.unknownReservation
        ? await this.resolvePixRecoveryCredentialIdentity(dto.provider, tx)
        : null;
      const blockers = this.validateProviderTransactionForReconciliation(
        local.receivable,
        dto.provider,
        providerTransactionId,
        providerTransaction,
        local.unknownReservation,
        credentialIdentity,
      );
      this.throwPixReconciliationBlockers(blockers);

      const intentData = {
        receivableId,
        provider: dto.provider,
        providerEnvironment:
          providerTransaction.environment ?? local.unknownReservation?.providerEnvironment ?? null,
        providerCredentialId:
          providerTransaction.providerCredentialId ??
          local.unknownReservation?.providerCredentialId ??
          null,
        providerCredentialFingerprint:
          providerTransaction.providerCredentialFingerprint ??
          local.unknownReservation?.providerCredentialFingerprint ??
          null,
        providerAccountIdHash:
          providerTransaction.providerAccountIdHash ??
          local.unknownReservation?.providerAccountIdHash ??
          null,
        providerApplicationId: providerTransaction.providerApplicationId ?? null,
        providerTransactionId,
        providerExternalReference:
          providerTransaction.externalReference ??
          local.unknownReservation?.providerExternalReference ??
          null,
        externalStatus: providerTransaction.externalStatus,
        externalDepixId: providerTransaction.externalDepixId,
        blockchainTxId: providerTransaction.blockchainTxId,
        status:
          providerTransaction.status === 'PAID' ? 'WAITING_PAYMENT' : providerTransaction.status,
        amount: local.receivable.amount,
        pixCopyPaste: providerTransaction.pixCopyPaste,
        qrCodeData: providerTransaction.qrCodeData,
        expiresAt: providerTransaction.expiresAt,
        lastSyncAt: new Date(),
        paidAt: null,
        failureCode: providerTransaction.failureCode,
        failureMessage: providerTransaction.failureMessage,
      } satisfies Prisma.PaymentIntentUncheckedCreateInput;
      const created = local.unknownReservation
        ? await tx.paymentIntent.update({
            where: { id: local.unknownReservation.id },
            data: intentData,
          })
        : await tx.paymentIntent.create({ data: intentData });

      await tx.clientEvent.create({
        data: {
          clientId: local.receivable.clientId!,
          type: 'PIX_PAYMENT_INTENT_CREATED',
          title: 'PIX reconciliado.',
          description:
            dto.reason?.trim() ||
            'Reconciliação de PIX criado no provider apos falha de persistencia local.',
          metadata: {
            receivableId,
            paymentIntentId: created.id,
            provider: dto.provider,
            providerTransactionId,
            reconciliation: true,
            idempotencyKey: dto.idempotencyKey ?? null,
          },
          createdByUserId: actorUserId,
        },
      });

      return created;
    });

    if (providerTransaction.status === 'PAID' && intent.status !== 'PAID') {
      return this.applyProviderStatus(intent.id, providerTransaction, actorUserId);
    }

    return this.presentPaymentIntent(intent);
  }

  async previewUncertainPixRecovery(
    paymentIntentId: string,
    dto: PreviewUncertainPixRecoveryDto,
    actorUserId: string,
  ) {
    const providerTransactionId = this.normalizeExternalTransactionId(dto.providerTransactionId);
    const intent = await this.prisma.paymentIntent.findUnique({
      where: { id: paymentIntentId },
      include: { receivable: { include: { client: true } } },
    });
    if (!intent || !intent.receivable) {
      throw new NotFoundException('Reserva PIX individual nao encontrada.');
    }

    const blockers = this.validateUncertainRecoveryReservation(
      intent,
      dto.provider,
      dto.credentialId,
    );
    const credentialId =
      intent.provider === 'MOCK' ? (dto.credentialId ?? null) : intent.providerCredentialId;
    let access: PixProviderCredentialAccess | null = null;
    let transaction: PaymentProviderTransaction | null = null;

    if (blockers.length === 0 && credentialId) {
      access = await this.paymentCredentials.resolvePixRecoveryAccess(dto.provider, credentialId);
      try {
        transaction = await this.fetchProviderTransactionWithAccess(
          dto.provider,
          providerTransactionId,
          access,
        );
        blockers.push(
          ...(await this.validateUncertainRecoveryTransaction(
            intent,
            intent.receivable,
            dto.provider,
            providerTransactionId,
            transaction,
            access,
          )),
        );
      } catch (error) {
        blockers.push({
          code: 'PROVIDER_QUERY_FAILED',
          message:
            error instanceof NotFoundException
              ? 'Transacao nao encontrada no provider usando a credencial selecionada.'
              : 'Nao foi possivel comprovar a transacao no provider. Nenhuma alteracao foi feita.',
        });
      }
    }

    const externalSnapshot = this.pixRecoveryExternalSnapshot(transaction);
    const proofHash = this.pixRecoveryProofHash({
      paymentIntentId,
      expectedIntentUpdatedAt: intent.updatedAt.toISOString(),
      provider: dto.provider,
      providerTransactionId,
      credentialId,
      environment: access?.environment ?? null,
      credentialFingerprint: access?.credentialFingerprint ?? null,
      providerAccountIdHash: access?.accountIdHash ?? null,
      externalSnapshot,
      blockers,
    });
    const expiresAt = new Date(Date.now() + pixRecoveryReviewMinutes * 60_000);
    const review = await this.prisma.$transaction(async (tx) => {
      const created = await tx.paymentIntentRecoveryReview.create({
        data: {
          paymentIntentId,
          provider: dto.provider,
          providerTransactionId,
          credentialId,
          environment: access?.environment ?? null,
          credentialFingerprint: access?.credentialFingerprint ?? null,
          providerAccountIdHash: access?.accountIdHash ?? null,
          expectedIntentUpdatedAt: intent.updatedAt,
          externalSnapshot,
          blockers,
          proofHash,
          status: blockers.length === 0 ? 'PREVIEWED' : 'BLOCKED',
          createdByUserId: actorUserId,
          expiresAt,
        },
      });
      await this.createPixRemoteEvent(tx, {
        data: {
          paymentIntentId,
          type: blockers.length === 0 ? 'RECOVERY_PREVIEWED' : 'RECOVERY_BLOCKED',
          provider: dto.provider,
          metadata: {
            reviewId: created.id,
            actorUserId,
            providerTransactionId,
            blockerCodes: blockers.map((blocker) => blocker.code),
          },
        },
      });
      return created;
    });

    return this.presentUncertainPixRecoveryReview(review, intent, transaction, blockers);
  }

  async confirmUncertainPixRecovery(
    paymentIntentId: string,
    dto: ConfirmUncertainPixRecoveryDto,
    actorUserId: string,
  ) {
    const justification = dto.justification.trim();
    const initialReview = await this.prisma.paymentIntentRecoveryReview.findUnique({
      where: { id: dto.reviewId },
    });
    if (!initialReview || initialReview.paymentIntentId !== paymentIntentId) {
      throw new NotFoundException('Preview de recuperacao PIX nao encontrado.');
    }
    if (!initialReview.credentialId) {
      throw new ConflictException('Preview sem identidade de credencial comprovada.');
    }

    const access = await this.paymentCredentials.resolvePixRecoveryAccess(
      initialReview.provider,
      initialReview.credentialId,
    );
    const transaction = await this.fetchProviderTransactionWithAccess(
      initialReview.provider,
      initialReview.providerTransactionId,
      access,
    );

    const adopted = await this.prisma.$transaction(async (tx) => {
      const review = await tx.paymentIntentRecoveryReview.findUnique({
        where: { id: dto.reviewId },
      });
      if (!review || review.paymentIntentId !== paymentIntentId) {
        throw new NotFoundException('Preview de recuperacao PIX nao encontrado.');
      }
      const intentBeforeLock = await tx.paymentIntent.findUnique({
        where: { id: paymentIntentId },
      });
      if (!intentBeforeLock?.receivableId) {
        throw new ConflictException('Reserva PIX sem recebivel individual vinculado.');
      }
      await this.acquirePixCreationLocks(tx, [intentBeforeLock.receivableId]);
      await this.acquirePixRecoveryTransactionLock(
        tx,
        review.provider,
        review.providerTransactionId,
      );

      const currentReview = await tx.paymentIntentRecoveryReview.findUniqueOrThrow({
        where: { id: review.id },
      });
      const intent = await tx.paymentIntent.findUnique({
        where: { id: paymentIntentId },
        include: { receivable: { include: { client: true, paymentTransaction: true } } },
      });
      if (!intent?.receivable) {
        throw new ConflictException('Reserva PIX sem recebivel individual vinculado.');
      }

      if (currentReview.status === 'ADOPTED') {
        const blockers = await this.validateUncertainRecoveryTransaction(
          intent,
          intent.receivable,
          currentReview.provider,
          currentReview.providerTransactionId,
          transaction,
          access,
          tx,
        );
        this.throwUncertainPixRecoveryBlockers(blockers);
        const historical = intent.receivable.status === 'PAGO';
        return {
          intent,
          applyPaid: !historical && transaction.status === 'PAID' && intent.status !== 'PAID',
          historical,
        };
      }
      if (currentReview.status !== 'PREVIEWED' || currentReview.expiresAt <= new Date()) {
        if (currentReview.status === 'PREVIEWED') {
          await tx.paymentIntentRecoveryReview.update({
            where: { id: currentReview.id },
            data: { status: 'EXPIRED' },
          });
        }
        throw new ConflictException('Preview expirado ou bloqueado; execute nova consulta.');
      }
      if (intent.updatedAt.getTime() !== currentReview.expectedIntentUpdatedAt.getTime()) {
        throw new ConflictException('Reserva PIX mudou depois do preview; execute nova consulta.');
      }

      const linked = await tx.paymentIntent.findFirst({
        where: {
          provider: currentReview.provider,
          providerTransactionId: currentReview.providerTransactionId,
        },
      });
      if (linked && linked.id !== intent.id) {
        throw new ConflictException('Transacao externa ja esta vinculada a outra cobranca.');
      }

      const blockers = await this.validateUncertainRecoveryTransaction(
        intent,
        intent.receivable,
        currentReview.provider,
        currentReview.providerTransactionId,
        transaction,
        access,
        tx,
      );
      this.throwUncertainPixRecoveryBlockers(blockers);

      const historical = intent.receivable.status === 'PAGO';
      const terminal = ['EXPIRED', 'CANCELED', 'FAILED', 'REFUNDED'].includes(transaction.status);
      const storedStatus =
        transaction.status === 'PAID' && !historical ? 'WAITING_PAYMENT' : transaction.status;
      const updated = await tx.paymentIntent.updateMany({
        where: {
          id: intent.id,
          updatedAt: currentReview.expectedIntentUpdatedAt,
          status: 'CREATED',
          providerTransactionId: null,
        },
        data: {
          provider: currentReview.provider,
          providerEnvironment: access.environment,
          providerCredentialId: access.credentialId,
          providerCredentialFingerprint: access.credentialFingerprint,
          providerAccountIdHash: access.accountIdHash,
          providerTransactionId: currentReview.providerTransactionId,
          providerExternalReference:
            transaction.externalReference ?? intent.providerExternalReference,
          providerApplicationId: transaction.providerApplicationId ?? null,
          externalStatus: transaction.externalStatus,
          externalDepixId: transaction.externalDepixId,
          blockchainTxId: transaction.blockchainTxId,
          status: storedStatus,
          amount: transaction.amount,
          pixCopyPaste: terminal || historical ? null : transaction.pixCopyPaste,
          qrCodeData: terminal || historical ? null : transaction.qrCodeData,
          expiresAt: transaction.expiresAt,
          paidAt: historical && transaction.status === 'PAID' ? transaction.paidAt : null,
          lastSyncAt: new Date(),
          failureCode: transaction.failureCode,
          failureMessage: transaction.failureMessage,
          remoteState: 'CONFIRMED',
          remoteConfirmedAt: new Date(),
          remoteUncertainAt: null,
          remoteLastErrorCode: null,
          remoteLastErrorMessage: null,
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException(
          'Reserva PIX mudou durante a confirmacao; execute novo preview.',
        );
      }

      const externalSnapshot = this.pixRecoveryExternalSnapshot(transaction);
      const proofHash = this.pixRecoveryProofHash({
        paymentIntentId,
        expectedIntentUpdatedAt: currentReview.expectedIntentUpdatedAt.toISOString(),
        provider: currentReview.provider,
        providerTransactionId: currentReview.providerTransactionId,
        credentialId: currentReview.credentialId,
        environment: access.environment,
        credentialFingerprint: access.credentialFingerprint,
        providerAccountIdHash: access.accountIdHash,
        externalSnapshot,
        blockers,
      });
      await tx.paymentIntentRecoveryReview.update({
        where: { id: currentReview.id },
        data: {
          status: 'ADOPTED',
          externalSnapshot,
          blockers,
          proofHash,
          justification,
          confirmedByUserId: actorUserId,
          confirmedAt: new Date(),
        },
      });
      await this.createPixRemoteEvent(tx, {
        data: {
          paymentIntentId,
          type: historical
            ? 'RECOVERY_ADOPTED_HISTORICAL'
            : terminal
              ? 'RECOVERY_ADOPTED_TERMINAL'
              : 'RECOVERY_ADOPTED_OPERATIONAL',
          provider: currentReview.provider,
          metadata: {
            reviewId: currentReview.id,
            actorUserId,
            providerTransactionId: currentReview.providerTransactionId,
            justification,
            receivableStatus: intent.receivable.status,
            financialEffectsAllowed: !historical,
          },
        },
      });
      await tx.clientEvent.create({
        data: {
          clientId: intent.receivable.clientId!,
          type: 'PIX_PAYMENT_STATUS_UPDATED',
          title: historical
            ? 'PIX externo vinculado somente ao historico.'
            : 'PIX externo recuperado com verificacao administrativa.',
          description: justification,
          metadata: {
            receivableId: intent.receivable.id,
            paymentIntentId,
            reviewId: currentReview.id,
            provider: currentReview.provider,
            providerTransactionId: currentReview.providerTransactionId,
            historicalOnly: historical,
            noFinancialEffects: historical,
          },
          createdByUserId: actorUserId,
        },
      });
      return {
        intent: await tx.paymentIntent.findUniqueOrThrow({ where: { id: paymentIntentId } }),
        applyPaid: transaction.status === 'PAID' && !historical,
        historical,
      };
    });

    if (adopted.applyPaid) {
      return this.applyProviderStatus(adopted.intent.id, transaction, actorUserId);
    }
    return {
      ...this.presentPaymentIntent(adopted.intent),
      recoveryMode: adopted.historical ? 'HISTORICAL_ONLY' : 'OPERATIONAL',
    };
  }

  async runPixUncertainRecoveryBatch(workerId: string, limit = 10) {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    await this.seedMissingPixRecoveryJobs(safeLimit);
    let processed = 0;

    while (processed < safeLimit) {
      const orphan = await this.claimPixOrphanWebhook(workerId);
      if (!orphan) break;
      await this.processClaimedPixOrphanWebhook(orphan.id, workerId);
      processed += 1;
    }

    while (processed < safeLimit) {
      const job = await this.claimPixAutomaticRecoveryJob(workerId);
      if (!job) break;
      await this.processClaimedPixRecoveryJob(job.id, workerId);
      processed += 1;
    }

    return { processed };
  }

  private async seedMissingPixRecoveryJobs(limit: number) {
    const intents = await this.prisma.paymentIntent.findMany({
      where: {
        remoteState: 'UNCERTAIN',
        status: 'CREATED',
        automaticRecoveryJob: null,
      },
      select: { id: true, provider: true },
      orderBy: { remoteUncertainAt: 'asc' },
      take: limit,
    });
    if (!intents.length) return;
    await this.prisma.pixAutomaticRecoveryJob.createMany({
      data: intents.map((intent) => ({
        paymentIntentId: intent.id,
        provider: intent.provider,
      })),
      skipDuplicates: true,
    });
  }

  private pixRecoveryLeaseMs() {
    return this.configuredMilliseconds('PIX_UNCERTAIN_RECOVERY_LEASE_MS', 120_000);
  }

  private async claimPixOrphanWebhook(workerId: string) {
    const now = new Date();
    const candidate = await this.prisma.paymentOrphanWebhookEvent.findFirst({
      where: {
        nextAttemptAt: { lte: now },
        OR: [
          { status: { in: ['RECEIVED', 'FAILED'] } },
          { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!candidate) return null;
    const claimed = await this.prisma.paymentOrphanWebhookEvent.updateMany({
      where: {
        id: candidate.id,
        nextAttemptAt: { lte: now },
        OR: [
          { status: { in: ['RECEIVED', 'FAILED'] } },
          { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
        ],
      },
      data: {
        status: 'PROCESSING',
        attemptCount: { increment: 1 },
        leaseOwner: workerId,
        leaseExpiresAt: new Date(now.getTime() + this.pixRecoveryLeaseMs()),
        lastErrorCode: null,
        lastErrorAt: null,
      },
    });
    return claimed.count === 1
      ? this.prisma.paymentOrphanWebhookEvent.findUnique({ where: { id: candidate.id } })
      : null;
  }

  private async claimPixAutomaticRecoveryJob(workerId: string) {
    const now = new Date();
    const candidate = await this.prisma.pixAutomaticRecoveryJob.findFirst({
      where: {
        nextAttemptAt: { lte: now },
        OR: [
          { status: { in: ['PENDING', 'FAILED'] } },
          { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!candidate) return null;
    const claimed = await this.prisma.pixAutomaticRecoveryJob.updateMany({
      where: {
        id: candidate.id,
        nextAttemptAt: { lte: now },
        OR: [
          { status: { in: ['PENDING', 'FAILED'] } },
          { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
        ],
      },
      data: {
        status: 'PROCESSING',
        attemptCount: { increment: 1 },
        leaseOwner: workerId,
        leaseExpiresAt: new Date(now.getTime() + this.pixRecoveryLeaseMs()),
        lastErrorCode: null,
        lastErrorAt: null,
      },
    });
    return claimed.count === 1
      ? this.prisma.pixAutomaticRecoveryJob.findUnique({ where: { id: candidate.id } })
      : null;
  }

  private async processClaimedPixOrphanWebhook(orphanId: string, workerId: string) {
    try {
      const orphan = await this.prisma.paymentOrphanWebhookEvent.findUniqueOrThrow({
        where: { id: orphanId },
      });
      if (orphan.status !== 'PROCESSING' || orphan.leaseOwner !== workerId) return;
      if (orphan.provider !== 'MERCADO_PAGO' || !orphan.credentialId) {
        await this.finishPixOrphanAsReview(orphan.id, workerId, 'PROVIDER_REQUIRES_PHASE2');
        return;
      }

      const access = await this.paymentCredentials.resolvePixRecoveryAccess(
        orphan.provider,
        orphan.credentialId,
      );
      if (
        access.environment !== orphan.environment ||
        access.credentialFingerprint !== orphan.credentialFingerprint ||
        access.accountIdHash !== orphan.accountIdHash
      ) {
        await this.finishPixOrphanAsReview(orphan.id, workerId, 'WEBHOOK_IDENTITY_CHANGED');
        return;
      }
      if (access.environment !== 'TEST') {
        await this.finishPixOrphanAsReview(
          orphan.id,
          workerId,
          'MERCADO_PAGO_PRODUCTION_AUTOMATIC_RECOVERY_BLOCKED',
        );
        return;
      }

      const transaction = await this.fetchProviderTransactionWithAccess(
        orphan.provider,
        orphan.providerTransactionId,
        access,
      );
      const externalReference = transaction.externalReference?.trim();
      if (!externalReference) {
        await this.finishPixOrphanAsReview(orphan.id, workerId, 'EXTERNAL_REFERENCE_MISSING');
        return;
      }

      const candidates = await this.prisma.paymentIntent.findMany({
        where: {
          provider: orphan.provider,
          providerExternalReference: externalReference,
          providerCredentialId: orphan.credentialId,
          providerEnvironment: orphan.environment,
          providerCredentialFingerprint: orphan.credentialFingerprint,
          providerAccountIdHash: orphan.accountIdHash,
          providerTransactionId: null,
          status: 'CREATED',
          remoteState: 'UNCERTAIN',
        },
        take: 2,
      });
      if (candidates.length !== 1) {
        await this.finishPixOrphanAsReview(
          orphan.id,
          workerId,
          candidates.length ? 'AMBIGUOUS_CORRELATION' : 'STRONG_CORRELATION_NOT_FOUND',
        );
        return;
      }

      await this.adoptAutomaticallyRecoveredPix(candidates[0]!.id, transaction, access);
      await this.prisma.$transaction(async (tx) => {
        await tx.paymentOrphanWebhookEvent.updateMany({
          where: { id: orphan.id, status: 'PROCESSING', leaseOwner: workerId },
          data: {
            status: 'COMPLETED',
            paymentIntentId: candidates[0]!.id,
            externalReference,
            leaseOwner: null,
            leaseExpiresAt: null,
            completedAt: new Date(),
          },
        });
        await tx.pixAutomaticRecoveryJob.updateMany({
          where: { paymentIntentId: candidates[0]!.id },
          data: {
            status: 'COMPLETED',
            leaseOwner: null,
            leaseExpiresAt: null,
            completedAt: new Date(),
          },
        });
      });
    } catch (error) {
      await this.retryPixOrphanWebhook(orphanId, workerId, error);
    }
  }

  private async processClaimedPixRecoveryJob(jobId: string, workerId: string) {
    const job = await this.prisma.pixAutomaticRecoveryJob.findUnique({ where: { id: jobId } });
    if (!job || job.status !== 'PROCESSING' || job.leaseOwner !== workerId) return;
    const intent = await this.prisma.paymentIntent.findUnique({
      where: { id: job.paymentIntentId },
    });
    if (!intent || intent.remoteState === 'CONFIRMED' || intent.status !== 'CREATED') {
      await this.completePixRecoveryJob(job.id, workerId);
      return;
    }
    if (intent.provider !== 'MERCADO_PAGO') {
      await this.finishPixRecoveryJobAsReview(job.id, workerId, 'PROVIDER_REQUIRES_PHASE2');
      return;
    }

    const pendingOrphan = await this.prisma.paymentOrphanWebhookEvent.count({
      where: {
        provider: intent.provider,
        credentialId: intent.providerCredentialId,
        ...(intent.providerAccountIdHash ? { accountIdHash: intent.providerAccountIdHash } : {}),
        status: { in: ['RECEIVED', 'PROCESSING', 'FAILED'] },
      },
    });
    if (pendingOrphan > 0) {
      await this.retryPixRecoveryJob(job.id, workerId, 'WAITING_AUTHENTICATED_WEBHOOK');
      return;
    }
    if (job.attemptCount >= job.maxAttempts) {
      await this.finishPixRecoveryJobAsReview(job.id, workerId, 'AUTOMATIC_EVIDENCE_NOT_FOUND');
      return;
    }
    await this.retryPixRecoveryJob(job.id, workerId, 'AUTOMATIC_EVIDENCE_NOT_FOUND');
  }

  private async adoptAutomaticallyRecoveredPix(
    paymentIntentId: string,
    transaction: PaymentProviderTransaction,
    access: PixProviderCredentialAccess,
  ) {
    const adopted = await this.prisma.$transaction(async (tx) => {
      const before = await tx.paymentIntent.findUnique({
        where: { id: paymentIntentId },
        include: {
          receivable: { include: { client: true, paymentTransaction: true } },
          paymentGroup: {
            include: {
              items: { include: { receivable: { include: { client: true } } } },
            },
          },
        },
      });
      if (!before) throw new NotFoundException('Reserva PIX automatica nao encontrada.');
      const receivableIds = before.receivableId
        ? [before.receivableId]
        : (before.paymentGroup?.items.map((item) => item.receivableId) ?? []);
      if (!receivableIds.length) throw new ConflictException('Reserva PIX sem escopo financeiro.');
      await this.acquirePixCreationLocks(tx, receivableIds);
      await this.acquirePixRecoveryTransactionLock(
        tx,
        transaction.provider,
        transaction.providerTransactionId,
      );

      const current = await tx.paymentIntent.findUniqueOrThrow({
        where: { id: paymentIntentId },
        include: {
          receivable: { include: { client: true, paymentTransaction: true } },
          paymentGroup: {
            include: {
              items: { include: { receivable: { include: { client: true } } } },
            },
          },
        },
      });
      const linked = await tx.paymentIntent.findFirst({
        where: {
          provider: transaction.provider,
          providerTransactionId: transaction.providerTransactionId,
          NOT: { id: current.id },
        },
      });
      if (linked) throw new ConflictException('Transacao externa ja vinculada a outra cobranca.');
      if (
        current.provider !== 'MERCADO_PAGO' ||
        transaction.provider !== current.provider ||
        current.providerCredentialId !== access.credentialId ||
        current.providerEnvironment !== access.environment ||
        current.providerCredentialFingerprint !== access.credentialFingerprint ||
        current.providerAccountIdHash !== access.accountIdHash ||
        (transaction.providerCredentialId != null &&
          transaction.providerCredentialId !== access.credentialId) ||
        (transaction.environment != null && transaction.environment !== access.environment) ||
        (transaction.providerCredentialFingerprint != null &&
          transaction.providerCredentialFingerprint !== access.credentialFingerprint) ||
        (transaction.providerAccountIdHash != null &&
          transaction.providerAccountIdHash !== access.accountIdHash) ||
        !current.providerExternalReference ||
        transaction.externalReference !== current.providerExternalReference ||
        !transaction.amount.equals(current.amount)
      ) {
        throw new ConflictException('Identidade externa automatica nao foi comprovada.');
      }

      const groupReceivables = current.paymentGroup?.items.map((item) => item.receivable) ?? [];
      const historical = current.receivable
        ? current.receivable.status === 'PAGO'
        : groupReceivables.length > 0 && groupReceivables.every((item) => item.status === 'PAGO');
      if (
        !current.receivable &&
        !historical &&
        groupReceivables.some((item) => item.status !== 'PENDENTE')
      ) {
        throw new ConflictException('Agrupamento mudou e exige revisao administrativa.');
      }
      if (current.receivable) {
        const blockers = await this.validateUncertainRecoveryTransaction(
          current,
          current.receivable,
          current.provider,
          transaction.providerTransactionId,
          transaction,
          access,
          tx,
        );
        this.throwUncertainPixRecoveryBlockers(blockers);
      }

      const terminal = ['EXPIRED', 'CANCELED', 'FAILED', 'REFUNDED'].includes(transaction.status);
      const storedStatus =
        transaction.status === 'PAID' && !historical ? 'WAITING_PAYMENT' : transaction.status;
      const updated = await tx.paymentIntent.updateMany({
        where: {
          id: current.id,
          status: 'CREATED',
          providerTransactionId: null,
          remoteState: 'UNCERTAIN',
        },
        data: {
          providerTransactionId: transaction.providerTransactionId,
          providerExternalReference: transaction.externalReference,
          providerApplicationId: transaction.providerApplicationId ?? null,
          externalStatus: transaction.externalStatus,
          externalDepixId: transaction.externalDepixId,
          blockchainTxId: transaction.blockchainTxId,
          status: storedStatus,
          amount: transaction.amount,
          pixCopyPaste: terminal || historical ? null : transaction.pixCopyPaste,
          qrCodeData: terminal || historical ? null : transaction.qrCodeData,
          expiresAt: transaction.expiresAt,
          paidAt: historical && transaction.status === 'PAID' ? transaction.paidAt : null,
          lastSyncAt: new Date(),
          failureCode: transaction.failureCode,
          failureMessage: transaction.failureMessage,
          remoteState: 'CONFIRMED',
          remoteConfirmedAt: new Date(),
          remoteUncertainAt: null,
          remoteLastErrorCode: null,
          remoteLastErrorMessage: null,
        },
      });
      if (updated.count !== 1) {
        const converged = await tx.paymentIntent.findUniqueOrThrow({ where: { id: current.id } });
        if (
          converged.providerTransactionId === transaction.providerTransactionId &&
          converged.remoteState === 'CONFIRMED'
        ) {
          return { intent: converged, applyPaid: false };
        }
        throw new ConflictException('Reserva PIX mudou durante recuperacao automatica.');
      }
      await this.createPixRemoteEvent(tx, {
        data: {
          paymentIntentId: current.id,
          type: historical
            ? 'AUTO_RECOVERY_HISTORICAL'
            : terminal
              ? 'AUTO_RECOVERY_TERMINAL'
              : 'AUTO_RECOVERY_CONFIRMED',
          provider: current.provider,
          metadata: {
            providerTransactionId: transaction.providerTransactionId,
            externalReference: transaction.externalReference,
            historicalOnly: historical,
          },
        },
      });
      if (current.paymentGroupId) {
        await tx.paymentGroup.update({
          where: { id: current.paymentGroupId },
          data: { status: this.paymentGroupStatusFromIntent(storedStatus) },
        });
      }
      return {
        intent: await tx.paymentIntent.findUniqueOrThrow({ where: { id: current.id } }),
        applyPaid: transaction.status === 'PAID' && !historical,
      };
    });

    if (adopted.applyPaid) {
      await this.applyProviderStatus(adopted.intent.id, transaction, null);
    }
  }

  private async finishPixOrphanAsReview(id: string, workerId: string, code: string) {
    await this.prisma.paymentOrphanWebhookEvent.updateMany({
      where: { id, status: 'PROCESSING', leaseOwner: workerId },
      data: {
        status: 'NEEDS_REVIEW',
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: code,
        lastErrorAt: new Date(),
      },
    });
  }

  private async retryPixOrphanWebhook(id: string, workerId: string, error: unknown) {
    const current = await this.prisma.paymentOrphanWebhookEvent.findUnique({ where: { id } });
    if (!current || current.status !== 'PROCESSING' || current.leaseOwner !== workerId) return;
    const exhausted = current.attemptCount >= 5;
    await this.prisma.paymentOrphanWebhookEvent.updateMany({
      where: { id, status: 'PROCESSING', leaseOwner: workerId },
      data: {
        status: exhausted ? 'NEEDS_REVIEW' : 'FAILED',
        nextAttemptAt: new Date(Date.now() + this.pixRecoveryBackoffMs(current.attemptCount)),
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: error instanceof Error ? error.constructor.name : 'UNKNOWN_ERROR',
        lastErrorAt: new Date(),
      },
    });
  }

  private async completePixRecoveryJob(id: string, workerId: string) {
    await this.prisma.pixAutomaticRecoveryJob.updateMany({
      where: { id, status: 'PROCESSING', leaseOwner: workerId },
      data: {
        status: 'COMPLETED',
        leaseOwner: null,
        leaseExpiresAt: null,
        completedAt: new Date(),
      },
    });
  }

  private async finishPixRecoveryJobAsReview(id: string, workerId: string, code: string) {
    await this.prisma.pixAutomaticRecoveryJob.updateMany({
      where: { id, status: 'PROCESSING', leaseOwner: workerId },
      data: {
        status: 'NEEDS_REVIEW',
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: code,
        lastErrorAt: new Date(),
      },
    });
  }

  private async retryPixRecoveryJob(id: string, workerId: string, code: string) {
    const current = await this.prisma.pixAutomaticRecoveryJob.findUnique({ where: { id } });
    if (!current || current.status !== 'PROCESSING' || current.leaseOwner !== workerId) return;
    const exhausted = current.attemptCount >= current.maxAttempts;
    await this.prisma.pixAutomaticRecoveryJob.updateMany({
      where: { id, status: 'PROCESSING', leaseOwner: workerId },
      data: {
        status: exhausted ? 'NEEDS_REVIEW' : 'FAILED',
        nextAttemptAt: new Date(Date.now() + this.pixRecoveryBackoffMs(current.attemptCount)),
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: code,
        lastErrorAt: new Date(),
      },
    });
  }

  private pixRecoveryBackoffMs(attempt: number) {
    return Math.min(3_600_000, 30_000 * 2 ** Math.max(0, attempt - 1));
  }

  async paymentIntentsSummary(query: PaymentIntentsSummaryDto) {
    const total = await this.prisma.paymentIntent.count({
      where: {
        OR: [
          { receivable: { clientId: query.clientId } },
          { paymentGroup: { clientId: query.clientId } },
        ],
      },
    });

    return { total };
  }

  async syncPaymentIntent(id: string, actorUserId: string) {
    const intent = await this.prisma.paymentIntent.findUnique({ where: { id } });

    if (!intent) {
      throw new NotFoundException('Intencao de pagamento nao encontrada.');
    }

    if (!intent.providerTransactionId) {
      throw new ConflictException('Intencao de pagamento sem transacao do provider.');
    }

    if (intent.provider === 'MERCADO_PAGO') {
      const transaction = await this.fetchProviderTransaction(
        intent.provider,
        intent.providerTransactionId,
      );
      this.validateMercadoPagoTransaction(intent, transaction);
      return this.applyProviderStatus(intent.id, transaction, actorUserId);
    }

    const providerStatus = await this.paymentProvider.getPixStatus(
      intent.providerTransactionId,
      intent.provider,
    );
    return this.applyProviderStatus(intent.id, providerStatus, actorUserId);
  }

  async confirmMockPaymentIntent(id: string, actorUserId: string) {
    if (this.config.get<string>('NODE_ENV') === 'production') {
      throw new NotFoundException('Intencao de pagamento nao encontrada.');
    }

    const intent = await this.prisma.paymentIntent.findUnique({ where: { id } });

    if (!intent) {
      throw new NotFoundException('Intencao de pagamento nao encontrada.');
    }

    if (!intent.providerTransactionId) {
      throw new ConflictException('Intencao de pagamento sem transacao do provider.');
    }

    if (intent.provider !== 'MOCK') {
      throw new ConflictException('Confirmacao mock permitida apenas para provider MOCK.');
    }

    if (!this.paymentProvider.markPixPaid) {
      throw new ConflictException('Provider atual nao suporta confirmacao mock.');
    }

    await this.paymentProvider.markPixPaid(intent.providerTransactionId);
    const providerStatus = await this.paymentProvider.getPixStatus(
      intent.providerTransactionId,
      intent.provider,
    );

    return this.applyProviderStatus(intent.id, providerStatus, actorUserId);
  }

  async cancelPaymentIntent(id: string, actorUserId: string) {
    const intent = await this.prisma.paymentIntent.findUnique({ where: { id } });

    if (!intent) {
      throw new NotFoundException('Intencao de pagamento nao encontrada.');
    }

    if (!intent.providerTransactionId) {
      throw new ConflictException('Intencao de pagamento sem transacao do provider.');
    }

    if (intent.status === 'PAID') {
      throw new ConflictException('PIX pago nao pode ser cancelado por esta rotina.');
    }

    if (!this.paymentProvider.cancelPix) {
      throw new ConflictException('Provider atual nao suporta cancelamento de PIX.');
    }

    const providerStatus = await this.paymentProvider.cancelPix(
      intent.providerTransactionId,
      intent.provider,
    );

    return this.applyProviderStatus(intent.id, providerStatus, actorUserId);
  }

  async processPaymentWebhook(
    provider: PaymentProviderCode,
    signature: string | undefined,
    rawBody: Buffer | undefined,
    payload: unknown,
    metadata: PaymentWebhookRequestMetadata = {},
  ) {
    this.ensureWebhookProvider(provider);

    if (provider === 'MERCADO_PAGO') {
      return this.processMercadoPagoWebhook(signature, payload, metadata);
    }

    if (!rawBody?.length) {
      throw new BadRequestException('Raw body obrigatorio para validar webhook.');
    }

    const webhookAccess = await this.getConfiguredWebhookAccess(provider);
    this.verifyWebhookSignature(signature, rawBody, webhookAccess.secret);

    const normalized = this.normalizeWebhookPayload(provider, payload);
    if ('ignored' in normalized) {
      return normalized;
    }

    const intent = await this.prisma.paymentIntent.findFirst({
      where: {
        provider,
        providerTransactionId: normalized.providerTransactionId,
      },
    });

    if (!intent) {
      await this.persistOrphanWebhook({
        provider,
        access: webhookAccess.access,
        requestId: this.webhookRequestIdentity(signature, normalized.eventKey),
        providerTransactionId: normalized.providerTransactionId,
        externalStatus: normalized.externalStatus ?? normalized.status,
        eventKey: normalized.eventKey,
        signatureDigest: this.webhookSignatureDigest(signature),
        snapshot: {
          status: normalized.status,
          externalStatus: normalized.externalStatus,
          paidAt: normalized.paidAt?.toISOString() ?? null,
        },
      });
      return { accepted: true, orphaned: true };
    }

    const eventKey = normalized.eventKey;

    try {
      await this.prisma.paymentWebhookEvent.create({
        data: {
          provider,
          providerTransactionId: normalized.providerTransactionId,
          status: normalized.externalStatus ?? normalized.status,
          eventKey,
          paymentIntentId: intent.id,
        },
      });
    } catch (error) {
      if (this.isUniqueConstraint(error)) {
        return this.presentPaymentIntent(intent);
      }

      throw error;
    }

    return this.applyProviderStatus(intent.id, normalized, null);
  }

  async payReceivable(id: string, dto: PayReceivableDto, actorUserId: string) {
    const paymentDate = parseBusinessDate(dto.paymentDate);

    try {
      const transaction = await this.prisma.$transaction(async (tx) => {
        await this.referralsService?.lockOperationalFence?.(tx);
        const receivable = await tx.receivable.findUnique({
          where: { id },
          include: {
            client: true,
            clientReference: { include: { plan: true } },
            financialCategory: true,
            renewal: true,
            paymentTransaction: true,
            paymentIntents: { orderBy: { createdAt: 'desc' } },
          },
        });

        if (!receivable) {
          throw new NotFoundException('Conta a receber nao encontrada.');
        }

        if (receivable.status !== 'PENDENTE') {
          throw new ConflictException('Apenas contas pendentes podem receber baixa.');
        }

        if (receivable.paymentTransaction) {
          throw new ConflictException('Esta conta a receber ja possui baixa financeira.');
        }

        const category = await this.resolveReceivableSettlementCategory(
          tx,
          receivable,
          dto.categoryId,
        );
        const description =
          receivable.purpose === 'MANUAL_CHARGE'
            ? receivable.description
            : `Recebimento: ${receivable.description}`;

        const createdTransaction = await tx.financialTransaction.create({
          data: {
            type: 'ENTRADA',
            origin: 'RECEIVABLE_PAYMENT',
            categoryId: category.id,
            clientId: receivable.clientId,
            clientReferenceId:
              receivable.purpose === 'MANUAL_CHARGE' ? null : receivable.clientReferenceId,
            receivableId: receivable.id,
            description,
            amount: receivable.amount,
            transactionDate: paymentDate,
            notes: this.optionalTrim(dto.notes),
            createdByUserId: actorUserId,
          },
        });

        await tx.receivable.update({
          where: { id: receivable.id },
          data: {
            status: 'PAGO',
            paidAt: paymentDate,
          },
        });

        if (receivable.purpose === 'MANUAL_CHARGE') {
          await this.createReceivableAuditEvent(tx, {
            receivableId: receivable.id,
            eventType: 'PAID',
            actorUserId,
            payerNameSnapshot: receivable.payerName,
            payerPhoneMasked: this.maskPhone(receivable.payerPhoneNormalized),
            metadata: {
              financialTransactionId: createdTransaction.id,
              amount: receivable.amount.toString(),
              paymentDate: formatBusinessDate(paymentDate),
              categoryId: category.id,
              source: 'manual_payment',
            },
          });
        }

        if (receivable.clientId) {
          await tx.clientEvent.create({
            data: {
              clientId: receivable.clientId,
              type: 'PAYMENT_REGISTERED',
              title:
                receivable.purpose === 'MANUAL_CHARGE'
                  ? 'Pagamento de cobranca avulsa registrado.'
                  : 'Pagamento registrado.',
              description: `${this.formatCurrency(receivable.amount)} recebido referente a ${receivable.description}.`,
              metadata: {
                receivableId: receivable.id,
                financialTransactionId: createdTransaction.id,
                amount: receivable.amount.toString(),
                paymentDate: formatBusinessDate(paymentDate),
                purpose: receivable.purpose,
              },
              createdByUserId: actorUserId,
            },
          });
        }

        await this.processPaidReceivableCycle(tx, receivable.id, actorUserId, {
          receivableWasPending: true,
        });

        return tx.financialTransaction.findUniqueOrThrow({
          where: { id: createdTransaction.id },
          include: {
            category: true,
            client: true,
            clientReference: true,
            receivable: { include: { clientReference: true } },
          },
        });
      });

      return this.presentTransaction(transaction);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Esta conta a receber ja possui baixa financeira.');
      }

      throw error;
    }
  }

  async cancelReceivable(id: string, dto: CancelReceivableDto, actorUserId: string) {
    const reason = dto.reason.trim();

    if (!reason) {
      throw new BadRequestException('Motivo obrigatorio para cancelar conta a receber.');
    }

    const receivable = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.receivable.findUnique({
        where: { id },
        include: {
          client: true,
          clientReference: { include: { plan: true } },
          financialCategory: true,
          renewal: true,
          paymentTransaction: true,
          paymentIntents: { orderBy: { createdAt: 'desc' } },
        },
      });

      if (!existing) {
        throw new NotFoundException('Conta a receber nao encontrada.');
      }

      if (existing.status !== 'PENDENTE') {
        throw new ConflictException('Apenas contas pendentes podem ser canceladas.');
      }

      const updated = await tx.receivable.update({
        where: { id: existing.id },
        data: {
          status: 'CANCELADO',
          canceledAt: new Date(),
          cancelReason: reason,
        },
        include: {
          client: true,
          clientReference: { include: { plan: true } },
          financialCategory: true,
          renewal: true,
          paymentTransaction: true,
          paymentIntents: { orderBy: { createdAt: 'desc' } },
        },
      });

      if (existing.purpose === 'MANUAL_CHARGE') {
        await this.createReceivableAuditEvent(tx, {
          receivableId: existing.id,
          eventType: 'CANCELED',
          actorUserId,
          payerNameSnapshot: existing.payerName,
          payerPhoneMasked: this.maskPhone(existing.payerPhoneNormalized),
          metadata: {
            reason,
            canceledAt: new Date().toISOString(),
          },
        });
      }

      if (existing.clientId) {
        await tx.clientEvent.create({
          data: {
            clientId: existing.clientId,
            type: 'RECEIVABLE_CANCELED',
            title:
              existing.purpose === 'MANUAL_CHARGE'
                ? 'Cobranca avulsa cancelada.'
                : 'Conta a receber cancelada.',
            description: `Motivo: ${reason}`,
            metadata: {
              receivableId: existing.id,
              reason,
              purpose: existing.purpose,
            },
            createdByUserId: actorUserId,
          },
        });
      }

      if (existing.purpose !== 'MANUAL_CHARGE') {
        await this.recoveryService?.cancelActiveForReceivable(
          tx,
          existing.id,
          'RECEIVABLE_CANCELED',
          'Conta a receber cancelada durante campanha de recuperacao.',
        );

        await this.cancelFutureBillingDispatchesForReceivable(
          tx,
          existing.id,
          'RECEIVABLE_CANCELED',
          'Cobranca futura cancelada porque a conta a receber foi cancelada.',
        );
      }

      return updated;
    });

    return this.presentReceivable(receivable);
  }

  private async applyProviderStatus(
    id: string,
    providerStatus: PaymentProviderStatus,
    actorUserId: string | null,
  ) {
    const synced = await this.prisma.$transaction(async (tx) => {
      await this.referralsService?.lockOperationalFence?.(tx);
      const current = await tx.paymentIntent.findUnique({ where: { id } });

      if (!current) {
        throw new NotFoundException('Intencao de pagamento nao encontrada.');
      }

      if (
        current.provider !== providerStatus.provider ||
        current.providerTransactionId !== providerStatus.providerTransactionId
      ) {
        throw new ConflictException('Status do provider nao corresponde a intencao de pagamento.');
      }

      if (
        current.provider === 'MERCADO_PAGO' &&
        ((current.status === 'PAID' &&
          providerStatus.status !== 'PAID' &&
          providerStatus.status !== 'REFUNDED') ||
          (current.status === 'REFUNDED' && providerStatus.status === 'PAID'))
      ) {
        return tx.paymentIntent.update({
          where: { id },
          data: { lastSyncAt: new Date() },
        });
      }

      if (providerStatus.status !== 'PAID') {
        const nextStatus =
          current.status === 'SUPERSEDED' && activePixStatuses.includes(providerStatus.status)
            ? 'SUPERSEDED'
            : providerStatus.status;
        const updated = await tx.paymentIntent.update({
          where: { id },
          data: {
            status: nextStatus,
            externalStatus: providerStatus.externalStatus,
            externalDepixId: providerStatus.externalDepixId,
            blockchainTxId: providerStatus.blockchainTxId,
            lastSyncAt: new Date(),
            failureCode: providerStatus.failureCode,
            failureMessage: providerStatus.failureMessage,
          },
        });

        if (current.paymentGroupId) {
          await tx.paymentGroup.update({
            where: { id: current.paymentGroupId },
            data: { status: this.paymentGroupStatusFromIntent(providerStatus.status) },
          });
        }

        if (providerStatus.status === 'REFUNDED' && current.receivableId) {
          const receivable = await tx.receivable.findUnique({
            where: { id: current.receivableId },
          });

          if (receivable) {
            const existingEvent = await tx.clientEvent.findFirst({
              where: {
                clientId: receivable.clientId!,
                type: 'PIX_PAYMENT_STATUS_UPDATED',
                metadata: { path: ['paymentIntentId'], equals: id },
              },
            });

            if (!existingEvent) {
              await tx.clientEvent.create({
                data: {
                  clientId: receivable.clientId!,
                  type: 'PIX_PAYMENT_STATUS_UPDATED',
                  title: 'PIX estornado no provider.',
                  description:
                    'Status refunded recebido. Historico financeiro preservado para conciliacao futura.',
                  metadata: {
                    receivableId: receivable.id,
                    paymentIntentId: id,
                    provider: current.provider,
                    providerTransactionId: current.providerTransactionId,
                    externalStatus: providerStatus.externalStatus,
                  },
                  createdByUserId: actorUserId,
                },
              });
            }
          }
        }

        return updated;
      }

      const paidAt = providerStatus.paidAt ?? new Date();
      const paidBusinessDate = parseSaoPauloBusinessDate(paidAt);

      if (current.paymentGroupId) {
        return this.applyPaidPaymentGroupStatus(
          tx,
          current,
          providerStatus,
          paidAt,
          paidBusinessDate,
          actorUserId,
        );
      }

      const acquired = await tx.paymentIntent.updateMany({
        where: { id, status: { not: 'PAID' } },
        data: {
          status: 'PAID',
          externalStatus: providerStatus.externalStatus,
          externalDepixId: providerStatus.externalDepixId,
          blockchainTxId: providerStatus.blockchainTxId,
          paidAt,
          lastSyncAt: new Date(),
          failureCode: null,
          failureMessage: null,
        },
      });

      if (acquired.count !== 1) {
        return tx.paymentIntent.update({
          where: { id },
          data: {
            externalStatus: providerStatus.externalStatus,
            externalDepixId: providerStatus.externalDepixId,
            blockchainTxId: providerStatus.blockchainTxId,
            lastSyncAt: new Date(),
            failureCode: providerStatus.failureCode,
            failureMessage: providerStatus.failureMessage,
          },
        });
      }

      if (!current.receivableId) {
        throw new ConflictException('Intencao de pagamento sem conta a receber vinculada.');
      }

      const receivable = await tx.receivable.findUnique({
        where: { id: current.receivableId },
        include: { paymentTransaction: true },
      });

      if (!receivable) {
        throw new NotFoundException('Conta a receber nao encontrada.');
      }

      const receivableWasPending = receivable.status === 'PENDENTE';

      if (receivableWasPending) {
        await tx.receivable.update({
          where: { id: receivable.id },
          data: { status: 'PAGO', paidAt: paidBusinessDate },
        });
      }

      await this.supersedeOpenSiblingPaymentIntents(tx, receivable.id, current.id);

      if (receivable.purpose === 'MANUAL_CHARGE') {
        await this.settleManualChargePayment(
          tx,
          receivable,
          current,
          paidBusinessDate,
          actorUserId,
        );

        return tx.paymentIntent.findUniqueOrThrow({ where: { id } });
      }

      if (!receivable.paymentTransaction) {
        const category = await this.ensureReceivablePaymentCategory(tx, receivable.purpose);
        const createdTransaction = await tx.financialTransaction.create({
          data: {
            type: 'ENTRADA',
            origin: 'RECEIVABLE_PAYMENT',
            categoryId: category.id,
            clientId: receivable.clientId!,
            clientReferenceId: receivable.clientReferenceId!,
            receivableId: receivable.id,
            description: `Recebimento PIX: ${receivable.description}`,
            amount: receivable.amount,
            transactionDate: paidBusinessDate,
            notes: `PIX ${current.provider}`,
            createdByUserId: actorUserId,
          },
        });

        const existingEvent = await tx.clientEvent.findFirst({
          where: {
            clientId: receivable.clientId!,
            type: 'PAYMENT_REGISTERED',
            metadata: { path: ['paymentIntentId'], equals: id },
          },
        });

        if (!existingEvent) {
          await tx.clientEvent.create({
            data: {
              clientId: receivable.clientId!,
              type: 'PAYMENT_REGISTERED',
              title: 'Pagamento PIX confirmado.',
              description: `${this.formatCurrency(receivable.amount)} recebido referente a ${receivable.description}.`,
              metadata: {
                receivableId: receivable.id,
                paymentIntentId: id,
                financialTransactionId: createdTransaction.id,
                amount: receivable.amount.toString(),
                paymentDate: formatBusinessDate(paidBusinessDate),
                provider: current.provider,
                providerTransactionId: current.providerTransactionId,
              },
              createdByUserId: actorUserId,
            },
          });
        }
      }

      await this.processPaidReceivableCycle(tx, receivable.id, actorUserId, {
        receivableWasPending,
      });

      return tx.paymentIntent.findUniqueOrThrow({ where: { id } });
    });

    return this.presentPaymentIntent(synced);
  }

  private async settleManualChargePayment(
    tx: Prisma.TransactionClient,
    receivable: Prisma.ReceivableGetPayload<{ include: { paymentTransaction: true } }>,
    intent: Prisma.PaymentIntentGetPayload<object>,
    paidBusinessDate: Date,
    actorUserId: string | null,
  ) {
    if (!receivable.financialCategoryId) {
      throw new ConflictException('Cobranca avulsa sem categoria financeira persistida.');
    }

    let financialTransactionId =
      typeof receivable.paymentTransaction?.id === 'string'
        ? receivable.paymentTransaction.id
        : null;

    if (!financialTransactionId) {
      const createdTransaction = await tx.financialTransaction.create({
        data: {
          type: 'ENTRADA',
          origin: 'RECEIVABLE_PAYMENT',
          categoryId: receivable.financialCategoryId,
          clientId: receivable.clientId,
          clientReferenceId: null,
          receivableId: receivable.id,
          description: receivable.description,
          amount: receivable.amount,
          transactionDate: paidBusinessDate,
          notes: `PIX ${intent.provider}`,
          createdByUserId: actorUserId,
        },
      });
      financialTransactionId = createdTransaction.id;
    }

    const paidAudit = await tx.receivableAuditEvent.findFirst({
      where: {
        receivableId: receivable.id,
        eventType: 'PAID',
      },
    });

    if (!paidAudit) {
      await this.createReceivableAuditEvent(tx, {
        receivableId: receivable.id,
        paymentIntentId: intent.id,
        eventType: 'PAID',
        actorUserId,
        provider: intent.provider,
        providerTransactionId: intent.providerTransactionId,
        payerNameSnapshot: receivable.payerName,
        payerPhoneMasked: this.maskPhone(receivable.payerPhoneNormalized),
        metadata: {
          amount: receivable.amount.toString(),
          paymentDate: formatBusinessDate(paidBusinessDate),
          categoryId: receivable.financialCategoryId,
          financialTransactionId,
        },
      });
    }

    if (receivable.clientId) {
      const existingEvent = await tx.clientEvent.findFirst({
        where: {
          clientId: receivable.clientId,
          type: 'PAYMENT_REGISTERED',
          metadata: { path: ['paymentIntentId'], equals: intent.id },
        },
      });

      if (!existingEvent) {
        await tx.clientEvent.create({
          data: {
            clientId: receivable.clientId,
            type: 'PAYMENT_REGISTERED',
            title: 'Pagamento de cobranca avulsa confirmado.',
            description: `${this.formatCurrency(receivable.amount)} recebido referente a ${receivable.description}.`,
            metadata: {
              receivableId: receivable.id,
              paymentIntentId: intent.id,
              financialTransactionId,
              amount: receivable.amount.toString(),
              paymentDate: formatBusinessDate(paidBusinessDate),
              provider: intent.provider,
              providerTransactionId: intent.providerTransactionId,
              purpose: receivable.purpose,
            },
            createdByUserId: actorUserId,
          },
        });
      }
    }
  }

  private async supersedeOpenSiblingPaymentIntents(
    tx: Prisma.TransactionClient,
    receivableId: string,
    paidIntentId: string,
  ) {
    await tx.paymentIntent.updateMany({
      where: {
        receivableId,
        id: { not: paidIntentId },
        status: { in: activePixStatuses },
      },
      data: {
        status: 'SUPERSEDED',
        lastSyncAt: new Date(),
      },
    });
  }

  async listTransactions(query: ListFinancialTransactionsDto) {
    const page = query.page ?? 1;
    const pageSize = Math.min(query.pageSize ?? 20, pageSizeLimit);
    const where = this.buildTransactionWhere(query);

    const [items, total] = await this.prisma.$transaction([
      this.prisma.financialTransaction.findMany({
        where,
        include: {
          category: true,
          client: true,
          clientReference: true,
          receivable: { include: { clientReference: true } },
        },
        orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.financialTransaction.count({ where }),
    ]);

    return {
      items: items.map((transaction) => this.presentTransaction(transaction)),
      pagination: this.presentPagination(page, pageSize, total),
    };
  }

  async getTransaction(id: string) {
    const transaction = await this.prisma.financialTransaction.findUnique({
      where: { id },
      include: {
        category: true,
        client: true,
        clientReference: true,
        receivable: { include: { clientReference: true } },
      },
    });

    if (!transaction) {
      throw new NotFoundException('Movimentacao financeira nao encontrada.');
    }

    return this.presentTransaction(transaction);
  }

  async createManualEntry(dto: CreateManualTransactionDto, actorUserId: string) {
    return this.createManualTransaction('ENTRADA', dto, actorUserId);
  }

  async createManualExpense(dto: CreateManualTransactionDto, actorUserId: string) {
    return this.createManualTransaction('SAIDA', dto, actorUserId);
  }

  async updateManualTransaction(id: string, dto: UpdateManualTransactionDto) {
    const existing = await this.prisma.financialTransaction.findUnique({ where: { id } });

    if (!existing) {
      throw new NotFoundException('Movimentacao financeira nao encontrada.');
    }

    this.ensureManualEditable(existing);

    const category =
      dto.categoryId !== undefined
        ? await this.ensureActiveCategory(this.prisma, dto.categoryId, existing.type)
        : null;

    if (dto.clientId !== undefined) {
      await this.ensureClientExists(dto.clientId);
    }
    if (dto.clientReferenceId !== undefined) {
      await this.ensureClientReference(dto.clientReferenceId, dto.clientId);
    }

    const transaction = await this.prisma.financialTransaction.update({
      where: { id },
      data: {
        ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
        ...(dto.amount !== undefined ? { amount: dto.amount } : {}),
        ...(dto.transactionDate !== undefined
          ? { transactionDate: parseBusinessDate(dto.transactionDate) }
          : {}),
        ...(dto.notes !== undefined ? { notes: this.optionalTrim(dto.notes) } : {}),
        ...(category ? { categoryId: category.id } : {}),
        ...(dto.clientId !== undefined ? { clientId: dto.clientId } : {}),
        ...(dto.clientReferenceId !== undefined
          ? { clientReferenceId: dto.clientReferenceId }
          : {}),
      },
      include: {
        category: true,
        client: true,
        clientReference: true,
        receivable: { include: { clientReference: true } },
      },
    });

    return this.presentTransaction(transaction);
  }

  async removeManualTransaction(id: string) {
    const existing = await this.prisma.financialTransaction.findUnique({
      where: { id },
      include: {
        category: true,
        client: true,
        clientReference: true,
        receivable: { include: { clientReference: true } },
      },
    });

    if (!existing) {
      throw new NotFoundException('Movimentacao financeira nao encontrada.');
    }

    this.ensureManualEditable(existing);
    await this.prisma.financialTransaction.delete({ where: { id } });

    return this.presentTransaction(existing);
  }

  async summary(query: FinancialSummaryDto) {
    const { startDate, endDate } = this.getSummaryRange(query);
    const today = parseBusinessDate(formatSaoPauloBusinessDate(new Date()));

    const [received, entries, expenses, pendingReceivables, overdueReceivables] =
      await this.prisma.$transaction([
        this.prisma.financialTransaction.aggregate({
          where: {
            type: 'ENTRADA',
            origin: { in: receivedTransactionOrigins },
            transactionDate: { gte: startDate, lte: endDate },
          },
          _sum: { amount: true },
        }),
        this.prisma.financialTransaction.aggregate({
          where: {
            type: 'ENTRADA',
            transactionDate: { gte: startDate, lte: endDate },
          },
          _sum: { amount: true },
        }),
        this.prisma.financialTransaction.aggregate({
          where: {
            type: 'SAIDA',
            transactionDate: { gte: startDate, lte: endDate },
          },
          _sum: { amount: true },
        }),
        this.prisma.receivable.aggregate({
          where: {
            status: 'PENDENTE',
            dueDate: { gte: today, lte: endDate },
          },
          _sum: { amount: true },
        }),
        this.prisma.receivable.aggregate({
          where: {
            status: 'PENDENTE',
            dueDate: { lt: today, gte: startDate },
          },
          _sum: { amount: true },
        }),
      ]);

    const entriesTotal = this.decimalToNumber(entries._sum.amount);
    const expensesTotal = this.decimalToNumber(expenses._sum.amount);

    return {
      startDate: formatBusinessDate(startDate),
      endDate: formatBusinessDate(endDate),
      received: this.formatDecimal(received._sum.amount),
      receivablePending: this.formatDecimal(pendingReceivables._sum.amount),
      receivableOverdue: this.formatDecimal(overdueReceivables._sum.amount),
      entries: entriesTotal.toFixed(2),
      expenses: expensesTotal.toFixed(2),
      balance: (entriesTotal - expensesTotal).toFixed(2),
    };
  }

  private async createManualTransaction(
    type: FinancialTransactionType,
    dto: CreateManualTransactionDto,
    actorUserId: string,
  ) {
    const category = await this.ensureActiveCategory(this.prisma, dto.categoryId, type);
    const transactionDate = parseBusinessDate(dto.transactionDate);

    if (dto.clientId) {
      await this.ensureClientExists(dto.clientId);
    }
    if (dto.clientReferenceId) {
      await this.ensureClientReference(dto.clientReferenceId, dto.clientId);
    }

    const transactionId = await this.prisma.$transaction(async (tx) => {
      const created = await tx.financialTransaction.create({
        data: {
          type,
          origin: 'MANUAL',
          categoryId: category.id,
          clientId: dto.clientId ?? null,
          clientReferenceId: dto.clientReferenceId ?? null,
          description: dto.description.trim(),
          amount: dto.amount,
          transactionDate,
          notes: this.optionalTrim(dto.notes),
          createdByUserId: actorUserId,
        },
        include: {
          category: true,
          client: true,
          clientReference: true,
          receivable: { include: { clientReference: true } },
        },
      });

      if (dto.clientId && type === 'ENTRADA') {
        await tx.clientEvent.create({
          data: {
            clientId: dto.clientId,
            type: 'FINANCIAL_TRANSACTION_CREATED',
            title: 'Entrada manual registrada.',
            description: `${this.formatCurrency(dto.amount)} registrado como ${dto.description.trim()}.`,
            metadata: {
              financialTransactionId: created.id,
              amount: dto.amount.toFixed(2),
              transactionDate: formatBusinessDate(transactionDate),
            },
            createdByUserId: actorUserId,
          },
        });
      }

      return created.id;
    });

    const transaction = await this.prisma.financialTransaction.findUniqueOrThrow({
      where: { id: transactionId },
      include: {
        category: true,
        client: true,
        clientReference: true,
        receivable: { include: { clientReference: true } },
      },
    });

    return this.presentTransaction(transaction);
  }

  private buildReceivableWhere(
    query: ListReceivablesDto,
    options: { includeStatus?: boolean } = {},
  ): Prisma.ReceivableWhereInput {
    const where: Prisma.ReceivableWhereInput = {};
    const includeStatus = options.includeStatus ?? true;

    if (query.clientId) {
      where.clientId = query.clientId;
    }

    if (query.clientReferenceId) {
      where.clientReferenceId = query.clientReferenceId;
    }

    if (includeStatus && query.status === 'VENCIDO') {
      where.status = 'PENDENTE';
      where.dueDate = { lt: parseBusinessDate(formatSaoPauloBusinessDate(new Date())) };
    } else if (includeStatus && query.status && query.status !== 'VENCIDO') {
      where.status = query.status;
    }

    if (query.dueDate) {
      where.dueDate = parseBusinessDate(query.dueDate);
    }

    if (query.startDate || query.endDate) {
      where.dueDate = {
        ...(typeof where.dueDate === 'object' && !Array.isArray(where.dueDate)
          ? where.dueDate
          : {}),
        ...(query.startDate ? { gte: parseBusinessDate(query.startDate) } : {}),
        ...(query.endDate ? { lte: parseBusinessDate(query.endDate) } : {}),
      };
    }

    if (query.search) {
      const search = query.search.trim();

      if (search) {
        const digits = search.replace(/\D/g, '');
        where.OR = [
          { description: { contains: search, mode: 'insensitive' } },
          { payerName: { contains: search, mode: 'insensitive' } },
          { client: { name: { contains: search, mode: 'insensitive' } } },
          { clientReference: { reference: { contains: search, mode: 'insensitive' } } },
        ];
        if (digits) {
          where.OR.push({ payerPhoneNormalized: { contains: digits } });
        }
      }
    }

    return where;
  }

  private buildTransactionWhere(
    query: ListFinancialTransactionsDto,
  ): Prisma.FinancialTransactionWhereInput {
    const where: Prisma.FinancialTransactionWhereInput = {};

    if (query.type) where.type = query.type;
    if (query.origin) where.origin = query.origin;
    if (query.categoryId) where.categoryId = query.categoryId;
    if (query.clientId) where.clientId = query.clientId;
    if (query.clientReferenceId) where.clientReferenceId = query.clientReferenceId;

    if (query.startDate || query.endDate) {
      where.transactionDate = {
        ...(query.startDate ? { gte: parseBusinessDate(query.startDate) } : {}),
        ...(query.endDate ? { lte: parseBusinessDate(query.endDate) } : {}),
      };
    }

    if (query.search) {
      const search = query.search.trim();

      if (search) {
        where.OR = [
          { description: { contains: search, mode: 'insensitive' } },
          { notes: { contains: search, mode: 'insensitive' } },
          { client: { name: { contains: search, mode: 'insensitive' } } },
          { clientReference: { reference: { contains: search, mode: 'insensitive' } } },
        ];
      }
    }

    return where;
  }

  private buildLegacyImportPaidWhere(
    query: ListReceivablesDto,
  ): Prisma.FinancialTransactionWhereInput {
    const where: Prisma.FinancialTransactionWhereInput = {
      type: 'ENTRADA',
      origin: 'LEGACY_IMPORT',
    };

    if (query.clientId) {
      where.clientId = query.clientId;
    }

    if (query.clientReferenceId) {
      where.clientReferenceId = query.clientReferenceId;
    }

    if (query.dueDate) {
      where.transactionDate = parseBusinessDate(query.dueDate);
    }

    if (query.startDate || query.endDate) {
      where.transactionDate = {
        ...(typeof where.transactionDate === 'object' && !Array.isArray(where.transactionDate)
          ? where.transactionDate
          : {}),
        ...(query.startDate ? { gte: parseBusinessDate(query.startDate) } : {}),
        ...(query.endDate ? { lte: parseBusinessDate(query.endDate) } : {}),
      };
    }

    if (query.search) {
      const search = query.search.trim();

      if (search) {
        where.OR = [
          { description: { contains: search, mode: 'insensitive' } },
          { notes: { contains: search, mode: 'insensitive' } },
          { client: { name: { contains: search, mode: 'insensitive' } } },
          { clientReference: { reference: { contains: search, mode: 'insensitive' } } },
        ];
      }
    }

    return where;
  }

  private async ensureReceivablePaymentCategory(
    tx: Prisma.TransactionClient | PrismaService,
    purpose: ReceivablePurpose,
  ) {
    const categoryName =
      purpose === 'INITIAL_ACTIVATION' || purpose === 'REACTIVATION' ? 'Ativação' : 'Renovação';
    const category = await this.findActiveEntryCategoryByName(tx, categoryName);

    if (!category) {
      throw new NotFoundException(`Categoria ${categoryName} ativa nao encontrada.`);
    }

    return category;
  }

  private async resolveReceivableSettlementCategory(
    tx: Prisma.TransactionClient | PrismaService,
    receivable: Pick<ReceivableWithRelations, 'financialCategoryId' | 'purpose'>,
    overrideCategoryId?: string,
  ) {
    if (receivable.purpose === 'MANUAL_CHARGE') {
      const categoryId = overrideCategoryId ?? receivable.financialCategoryId;

      if (!categoryId) {
        throw new ConflictException('Cobranca avulsa sem categoria financeira persistida.');
      }

      return this.ensureActiveCategory(tx, categoryId, 'ENTRADA');
    }

    return overrideCategoryId
      ? this.ensureActiveCategory(tx, overrideCategoryId, 'ENTRADA')
      : this.ensureReceivablePaymentCategory(tx, receivable.purpose);
  }

  private async ensureRenewalCategory(tx: Prisma.TransactionClient | PrismaService) {
    const category = await this.findActiveEntryCategoryByName(tx, 'Renovação');

    if (!category) {
      throw new NotFoundException('Categoria Renovação ativa nao encontrada.');
    }

    return category;
  }

  private async findActiveEntryCategoryByName(
    tx: Prisma.TransactionClient | PrismaService,
    name: string,
  ) {
    return tx.financialCategory.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, type: 'ENTRADA', active: true },
    });
  }

  private async ensureActiveCategory(
    tx: Prisma.TransactionClient | PrismaService,
    id: string,
    type: FinancialTransactionType,
  ) {
    const category = await tx.financialCategory.findFirst({
      where: { id, active: true },
    });

    if (!category) {
      throw new NotFoundException('Categoria financeira ativa nao encontrada.');
    }

    if (category.type !== type) {
      throw new BadRequestException('Categoria incompativel com o tipo da movimentacao.');
    }

    return category;
  }

  private async ensureClientExists(id: string) {
    const exists = await this.prisma.client.count({ where: { id } });

    if (!exists) {
      throw new NotFoundException('Cliente nao encontrado.');
    }
  }

  private async ensureClientReference(id: string, clientId?: string) {
    const reference = await this.prisma.clientReference.findUnique({ where: { id } });

    if (!reference) {
      throw new NotFoundException('Referencia do cliente nao encontrada.');
    }

    if (clientId && reference.clientId !== clientId) {
      throw new BadRequestException('Referencia nao pertence ao cliente informado.');
    }

    return reference;
  }

  private async resolveManualChargePayer(tx: Prisma.TransactionClient, dto: CreateManualChargeDto) {
    if (dto.payerType === ManualChargePayerType.REGISTERED_CLIENT) {
      if (!dto.clientId) {
        throw new BadRequestException('Cliente obrigatorio para cobranca avulsa cadastrada.');
      }

      await this.acquireClientPhoneLock(tx, dto.clientId);
      const client = await tx.client.findUnique({ where: { id: dto.clientId } });

      if (!client) {
        throw new NotFoundException('Cliente nao encontrado.');
      }

      return {
        clientId: client.id,
        payerName: client.name,
        payerPhone: client.phone,
        payerPhoneNormalized: this.requireFinancialPhone(client, true),
      };
    }

    if (dto.clientId) {
      throw new BadRequestException('Pagador avulso nao deve informar cliente.');
    }

    const payerName = dto.payerName?.trim();
    const payerPhone = dto.payerPhone?.trim();

    if (!payerName) {
      throw new BadRequestException('Nome do pagador obrigatorio.');
    }

    if (!payerPhone) {
      throw new BadRequestException('Telefone do pagador obrigatorio.');
    }

    const payerPhoneNormalized = this.requireExplicitFinancialPhone(payerPhone);

    return {
      clientId: null,
      payerName,
      payerPhone,
      payerPhoneNormalized,
    };
  }

  private maskPhone(value: string | null | undefined) {
    const digits = value?.replace(/\D/g, '') ?? '';

    if (digits.length <= 4) {
      return digits ? '*'.repeat(digits.length) : null;
    }

    return `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
  }

  private resolveReceivablePixPayer(
    receivable: Prisma.ReceivableGetPayload<{ include: { client: true } }>,
    allowInternationalManual = false,
  ) {
    if (receivable.purpose === 'MANUAL_CHARGE') {
      if (!receivable.payerName || !receivable.payerPhoneNormalized) {
        throw new ConflictException('Cobranca avulsa sem snapshot de pagador.');
      }

      const input = receivable.client
        ? {
            phone: receivable.payerPhone,
            phoneNormalized: receivable.payerPhoneNormalized,
            phoneE164: receivable.client.phoneE164,
          }
        : {
            phone: receivable.payerPhone,
            phoneNormalized: receivable.payerPhoneNormalized,
          };
      const phoneNormalized = this.requireFinancialPhone(input, allowInternationalManual);

      return {
        name: receivable.payerName,
        phoneNormalized,
        providerPhone: this.providerPayerPhone(input, phoneNormalized),
      };
    }

    if (!receivable.client?.name || !receivable.client.phoneNormalized) {
      throw new ConflictException('Conta a receber sem cliente valido para gerar PIX.');
    }

    const phoneNormalized = this.requireFinancialPhone(receivable.client, allowInternationalManual);

    return {
      name: receivable.client.name,
      phoneNormalized,
      providerPhone: this.providerPayerPhone(receivable.client, phoneNormalized),
    };
  }

  private providerPayerPhone(
    input: { phone?: string | null; phoneNormalized: string; phoneE164?: string | null },
    validatedPhone: string,
  ) {
    const identity = resolveCanonicalPhoneIdentity(input);
    return identity.status === 'valid' && identity.country !== 'BR' ? undefined : validatedPhone;
  }

  private assertAutomatedBillingContext(
    receivable: Prisma.ReceivableGetPayload<{
      include: { clientReference: { include: { plan: true } } };
    }>,
  ) {
    const reference = receivable.clientReference;
    if (!reference || reference.status !== 'ATIVO') {
      throw new ConflictException('Referencia financeira nao esta ativa para cobranca automatica.');
    }
    if (!reference.plan.active) {
      throw new ConflictException('Plano inativo nao permite nova cobranca automatica.');
    }
  }

  private requireFinancialPhone(
    input: {
      phone?: string | null;
      phoneNormalized: string;
      phoneE164?: string | null;
    },
    allowInternationalManual: boolean,
  ) {
    if (!allowInternationalManual) {
      return this.requireBrazilianFinancialPhone(input);
    }

    const identity = resolveCanonicalPhoneIdentity(input);

    if (identity.status === 'valid') return identity.digits;
    if (identity.reason === 'IDENTITY_MISMATCH') {
      throw new ConflictException('Identidades telefonicas do pagador estao divergentes.');
    }

    const brazilian = resolveBrazilianOperationalPhone(input);
    if (brazilian.status === 'valid') return brazilian.digits;
    if (brazilian.reason === 'PHONE_IDENTITY_MISMATCH') {
      throw new ConflictException('Identidades telefonicas do pagador estao divergentes.');
    }

    throw new ConflictException('Telefone do pagador invalido.');
  }

  private requireExplicitFinancialPhone(phone: string) {
    const identity = resolveCanonicalPhoneIdentity({ phone });
    if (identity.status === 'valid') return identity.digits;

    const brazilian = resolveBrazilianOperationalPhone({
      phone,
      phoneNormalized: phone,
    });
    if (brazilian.status === 'valid') return brazilian.digits;

    throw new BadRequestException('Telefone do pagador invalido.');
  }

  private requireBrazilianFinancialPhone(input: {
    phone?: string | null;
    phoneNormalized: string;
    phoneE164?: string | null;
  }) {
    const identity = resolveBrazilianOperationalPhone(input);

    if (identity.status === 'valid') {
      return identity.digits;
    }

    if (identity.reason === 'INTERNATIONAL_PHONE') {
      throw new ConflictException('Operacao financeira internacional ainda nao esta habilitada.');
    }

    if (identity.reason === 'PHONE_IDENTITY_MISMATCH') {
      throw new ConflictException('Identidades telefonicas do pagador estao divergentes.');
    }

    throw new ConflictException('Telefone do pagador invalido.');
  }

  private async resolvePixProvider(input: {
    client: { preferredPixProvider: PaymentProviderCode | null } | null;
    explicitProvider: PaymentProviderCode | undefined;
  }) {
    if (input.explicitProvider) return input.explicitProvider;

    const preferredProvider = input.client?.preferredPixProvider;
    if (!preferredProvider) return undefined;

    try {
      await this.paymentCredentials.ensureEligiblePixCreationProvider(preferredProvider);
    } catch {
      throw new ConflictException(
        `Provider PIX preferido do cliente indisponivel ou nao configurado: ${paymentProviderDisplayName(
          preferredProvider,
        )}.`,
      );
    }

    return preferredProvider;
  }

  private async createReceivableAuditEvent(
    tx: Prisma.TransactionClient,
    data: {
      actorUserId?: string | null;
      eventType: Prisma.ReceivableAuditEventCreateInput['eventType'];
      metadata?: Prisma.InputJsonValue;
      messageDispatchId?: string | null;
      payerNameSnapshot?: string | null;
      payerPhoneMasked?: string | null;
      paymentIntentId?: string | null;
      provider?: PaymentProviderCode | null;
      providerTransactionId?: string | null;
      receivableId: string;
    },
  ) {
    const createData: Prisma.ReceivableAuditEventUncheckedCreateInput = {
      receivableId: data.receivableId,
      eventType: data.eventType,
      actorUserId: data.actorUserId ?? null,
      paymentIntentId: data.paymentIntentId ?? null,
      messageDispatchId: data.messageDispatchId ?? null,
      provider: data.provider ?? null,
      providerTransactionId: data.providerTransactionId ?? null,
      payerNameSnapshot: data.payerNameSnapshot ?? null,
      payerPhoneMasked: data.payerPhoneMasked ?? null,
    };

    if (data.metadata !== undefined) {
      createData.metadata = data.metadata;
    }

    return tx.receivableAuditEvent.create({ data: createData });
  }

  private async processPaidReceivableCycle(
    tx: Prisma.TransactionClient,
    receivableId: string,
    actorUserId: string | null,
    options: { receivableWasPending: boolean },
  ) {
    const receivable = await tx.receivable.findUnique({
      where: { id: receivableId },
      select: { purpose: true },
    });

    if (!receivable || receivable.purpose === 'MANUAL_CHARGE') {
      return;
    }

    if (options.receivableWasPending) {
      await this.cancelFutureBillingDispatchesForReceivable(
        tx,
        receivableId,
        'RECEIVABLE_PAID',
        'Cobranca futura cancelada porque a conta a receber foi paga.',
      );

      await this.recoveryService?.cancelActiveForReceivable(
        tx,
        receivableId,
        'RECEIVABLE_PAID',
        'Conta a receber paga durante campanha de recuperacao.',
      );
    }

    await this.activateClientAfterInitialPayment(tx, receivableId, actorUserId);
    await this.activateClientReferenceAfterReactivationPayment(
      tx,
      receivableId,
      actorUserId,
      options,
    );
    await this.advanceClientReferenceAfterRenewalPayment(tx, receivableId, actorUserId, options);
  }

  private async applyPaidPaymentGroupStatus(
    tx: Prisma.TransactionClient,
    current: Prisma.PaymentIntentGetPayload<object>,
    providerStatus: PaymentProviderStatus,
    paidAt: Date,
    paidBusinessDate: Date,
    actorUserId: string | null,
  ) {
    const group = await tx.paymentGroup.findUnique({
      where: { id: current.paymentGroupId ?? '' },
      include: {
        items: {
          include: {
            receivable: {
              include: {
                client: true,
                clientReference: { include: { plan: true } },
                paymentTransaction: true,
              },
            },
          },
        },
      },
    });

    if (!group) {
      throw new NotFoundException('Agrupamento de pagamento nao encontrado.');
    }

    if (current.status === 'PAID' || group.status === 'PAID') {
      return tx.paymentIntent.update({
        where: { id: current.id },
        data: {
          externalStatus: providerStatus.externalStatus,
          externalDepixId: providerStatus.externalDepixId,
          blockchainTxId: providerStatus.blockchainTxId,
          lastSyncAt: new Date(),
          failureCode: providerStatus.failureCode,
          failureMessage: providerStatus.failureMessage,
        },
      });
    }

    const invalid = group.items.find(
      (item) =>
        item.receivable.status !== 'PENDENTE' ||
        Boolean(item.receivable.paymentTransaction) ||
        !item.amount.equals(item.receivable.amount),
    );

    if (invalid) {
      throw new ConflictException(
        'Pagamento agrupado possui conta divergente. Revise o agrupamento antes de confirmar.',
      );
    }

    const acquired = await tx.paymentIntent.updateMany({
      where: { id: current.id, status: { not: 'PAID' } },
      data: {
        status: 'PAID',
        externalStatus: providerStatus.externalStatus,
        externalDepixId: providerStatus.externalDepixId,
        blockchainTxId: providerStatus.blockchainTxId,
        paidAt,
        lastSyncAt: new Date(),
        failureCode: null,
        failureMessage: null,
      },
    });

    if (acquired.count !== 1) {
      return tx.paymentIntent.update({
        where: { id: current.id },
        data: {
          externalStatus: providerStatus.externalStatus,
          externalDepixId: providerStatus.externalDepixId,
          blockchainTxId: providerStatus.blockchainTxId,
          lastSyncAt: new Date(),
          failureCode: providerStatus.failureCode,
          failureMessage: providerStatus.failureMessage,
        },
      });
    }

    await tx.paymentGroup.update({
      where: { id: group.id },
      data: { status: 'PAID', paidAt: paidBusinessDate },
    });

    const receivableIds = group.items.map((item) => item.receivableId);

    for (const item of group.items) {
      const { receivable } = item;
      const category = await this.ensureReceivablePaymentCategory(tx, receivable.purpose);
      const createdTransaction = await tx.financialTransaction.create({
        data: {
          type: 'ENTRADA',
          origin: 'RECEIVABLE_PAYMENT',
          categoryId: category.id,
          clientId: receivable.clientId!,
          clientReferenceId: receivable.clientReferenceId!,
          receivableId: receivable.id,
          paymentGroupId: group.id,
          description: `Recebimento PIX agrupado: ${receivable.description}`,
          amount: receivable.amount,
          transactionDate: paidBusinessDate,
          notes: `PIX ${current.provider}`,
          createdByUserId: actorUserId,
        },
      });

      await tx.receivable.update({
        where: { id: receivable.id },
        data: { status: 'PAGO', paidAt: paidBusinessDate },
      });

      await tx.clientEvent.create({
        data: {
          clientId: receivable.clientId!,
          type: 'PAYMENT_REGISTERED',
          title: 'Pagamento PIX agrupado confirmado.',
          description: `${this.formatCurrency(receivable.amount)} recebido referente a ${receivable.description}.`,
          metadata: {
            paymentGroupId: group.id,
            receivableId: receivable.id,
            paymentIntentId: current.id,
            financialTransactionId: createdTransaction.id,
            amount: receivable.amount.toString(),
            paymentDate: formatBusinessDate(paidBusinessDate),
            provider: current.provider,
            providerTransactionId: current.providerTransactionId,
          },
          createdByUserId: actorUserId,
        },
      });

      await this.processPaidReceivableCycle(tx, receivable.id, actorUserId, {
        receivableWasPending: true,
      });
    }

    await tx.clientEvent.create({
      data: {
        clientId: group.clientId,
        type: 'PAYMENT_REGISTERED',
        title: 'Pagamento agrupado confirmado.',
        description: `${group.items.length} contas quitadas. Total: ${this.formatCurrency(group.totalAmount)}.`,
        metadata: {
          paymentGroupId: group.id,
          paymentIntentId: current.id,
          receivableIds,
          amount: group.totalAmount.toString(),
          paymentDate: formatBusinessDate(paidBusinessDate),
          provider: current.provider,
          providerTransactionId: current.providerTransactionId,
        },
        createdByUserId: actorUserId,
      },
    });

    return tx.paymentIntent.findUniqueOrThrow({ where: { id: current.id } });
  }

  private paymentGroupStatusFromIntent(status: PaymentIntentStatus) {
    if (status === 'EXPIRED' || status === 'CANCELED' || status === 'FAILED') {
      return status;
    }

    if (status === 'PAID') {
      return 'PAID';
    }

    return 'WAITING_PAYMENT';
  }

  private async cancelFutureBillingDispatchesForReceivable(
    tx: Prisma.TransactionClient,
    receivableId: string,
    errorCode: string,
    errorMessage: string,
  ) {
    await tx.messageDispatch.updateMany({
      where: {
        origin: 'BILLING',
        status: { in: ['SCHEDULED', 'FAILED'] },
        OR: [{ receivableId }, { items: { some: { receivableId } } }],
      },
      data: {
        status: 'CANCELED',
        errorCode,
        errorMessage,
        nextAttemptAt: null,
      },
    });
  }

  private async activateClientAfterInitialPayment(
    tx: Prisma.TransactionClient,
    receivableId: string,
    actorUserId: string | null,
  ) {
    const receivable = await tx.receivable.findUnique({
      where: { id: receivableId },
      include: {
        client: { include: { plan: true } },
        clientReference: { include: { plan: true } },
      },
    });

    if (!receivable || receivable.purpose !== 'INITIAL_ACTIVATION') {
      return;
    }

    const reference = receivable.clientReference ?? receivable.client;
    if (!reference) {
      return;
    }

    if (receivable.status !== 'PAGO') {
      return;
    }

    if (!['PENDENTE_PAGAMENTO', 'ATIVO'].includes(reference.status)) {
      return;
    }

    if (reference.status === 'PENDENTE_PAGAMENTO') {
      const previousStatus = reference.status;
      const previousClientStatus = receivable.client!.status;
      const anchorDay = reference.billingAnchorDay;
      const nextDueDate = addCalendarMonthsPreservingAnchor(
        receivable.dueDate,
        'plan' in reference
          ? reference.plan.durationMonths
          : receivable.client!.plan.durationMonths,
        anchorDay,
      );

      if (tx.clientReference) {
        await tx.clientReference.update({
          where: { id: receivable.clientReferenceId! },
          data: {
            status: 'ATIVO',
            dueDate: nextDueDate,
            billingAnchorDay: anchorDay,
          },
        });

        await this.receivableCycleService?.ensureCurrentCycleReceivable(
          receivable.clientReferenceId!,
          tx,
        );

        if (previousClientStatus !== 'ATIVO') {
          await tx.client.update({
            where: { id: receivable.clientId! },
            data: { status: 'ATIVO' },
          });

          await tx.clientStatusHistory.create({
            data: {
              clientId: receivable.clientId!,
              previousStatus: previousClientStatus,
              newStatus: 'ATIVO',
              reason: 'Cliente ativado apos pagamento inicial.',
              changedByUserId: actorUserId,
            },
          });
        }
      } else {
        await tx.client.update({
          where: { id: receivable.clientId! },
          data: {
            status: 'ATIVO',
            dueDate: nextDueDate,
            billingAnchorDay: anchorDay,
          },
        });
      }

      await tx.clientStatusHistory.create({
        data: {
          clientId: receivable.clientId!,
          ...(receivable.clientReferenceId
            ? { clientReferenceId: receivable.clientReferenceId }
            : {}),
          previousStatus,
          newStatus: 'ATIVO',
          reason: 'Ativacao automatica apos pagamento inicial.',
          changedByUserId: actorUserId,
        },
      });

      await tx.clientEvent.create({
        data: {
          clientId: receivable.clientId!,
          type: 'STATUS_CHANGED',
          title: 'Referencia ativada pelo primeiro pagamento.',
          description: `Status alterado de ${previousStatus} para ATIVO. Proximo vencimento: ${formatBusinessDate(nextDueDate)}.`,
          metadata: {
            receivableId,
            clientReferenceId: receivable.clientReferenceId!,
            previousStatus,
            newStatus: 'ATIVO',
            originalDueDate: formatBusinessDate(receivable.dueDate),
            nextDueDate: formatBusinessDate(nextDueDate),
            billingAnchorDay: anchorDay,
            planId: reference.planId,
            durationMonths:
              'plan' in reference
                ? reference.plan.durationMonths
                : receivable.client!.plan.durationMonths,
          },
          createdByUserId: actorUserId,
        },
      });
    }

    if (!this.referralsService) {
      throw new ConflictException('Servico de indicacoes indisponivel para qualificar indicacao.');
    }

    if (!receivable.clientReferenceId) {
      return;
    }

    await this.referralsService.qualifyAfterInitialActivation(
      tx,
      receivable.clientId!,
      receivable.clientReferenceId,
      receivableId,
      actorUserId,
    );
  }

  private async activateClientReferenceAfterReactivationPayment(
    tx: Prisma.TransactionClient,
    receivableId: string,
    actorUserId: string | null,
    options: { receivableWasPending: boolean },
  ) {
    if (!options.receivableWasPending) {
      return;
    }

    const receivable = await tx.receivable.findUnique({
      where: { id: receivableId },
      include: {
        client: true,
        clientReference: { include: { plan: true } },
        reactivation: { include: { plan: true } },
      },
    });

    if (
      !receivable ||
      receivable.purpose !== 'REACTIVATION' ||
      receivable.status !== 'PAGO' ||
      !receivable.clientReference ||
      !receivable.reactivation
    ) {
      return;
    }

    const { reactivation } = receivable;

    if (reactivation.status !== 'PENDING') {
      return;
    }

    const reference = receivable.clientReference;
    const previousReferenceStatus = reference.status;
    const previousClientStatus = receivable.client!.status;
    const nextDueDate = addCalendarMonthsPreservingAnchor(
      reactivation.activationDate,
      reactivation.plan.durationMonths,
      reactivation.billingAnchorDay,
    );

    await tx.clientReference.update({
      where: { id: reference.id },
      data: {
        status: 'ATIVO',
        planId: reactivation.planId,
        recurringValue: reactivation.recurringValue,
        dueDate: nextDueDate,
        billingAnchorDay: reactivation.billingAnchorDay,
      },
    });

    if (previousReferenceStatus !== 'ATIVO') {
      await tx.clientStatusHistory.create({
        data: {
          clientId: receivable.clientId!,
          clientReferenceId: reference.id,
          previousStatus: previousReferenceStatus,
          newStatus: 'ATIVO',
          reason: 'Reativacao apos pagamento confirmado.',
          changedByUserId: actorUserId,
        },
      });
    }

    if (previousClientStatus !== 'ATIVO') {
      await tx.client.update({
        where: { id: receivable.clientId! },
        data: { status: 'ATIVO' },
      });

      await tx.clientStatusHistory.create({
        data: {
          clientId: receivable.clientId!,
          previousStatus: previousClientStatus,
          newStatus: 'ATIVO',
          reason: 'Cliente reativado apos pagamento de referencia.',
          changedByUserId: actorUserId,
        },
      });
    }

    await tx.clientReferenceReactivation.update({
      where: { id: reactivation.id },
      data: { status: 'PAID', paidAt: receivable.paidAt ?? new Date() },
    });

    await this.receivableCycleService?.ensureCurrentCycleReceivable(reference.id, tx);

    await tx.clientEvent.create({
      data: {
        clientId: receivable.clientId!,
        type: 'CLIENT_REFERENCE_REACTIVATED',
        title: `Referencia ${reference.reference} reativada.`,
        description: `Proximo vencimento: ${formatBusinessDate(nextDueDate)}.`,
        metadata: {
          reactivationId: reactivation.id,
          receivableId,
          clientReferenceId: reference.id,
          reference: reference.reference,
          previousClientStatus,
          previousReferenceStatus,
          newStatus: 'ATIVO',
          previousPlanId: reactivation.previousPlanId,
          previousPlanName: reactivation.previousPlanName,
          previousAmount: reactivation.previousAmount?.toString() ?? null,
          previousDueDate: reactivation.previousDueDate
            ? formatBusinessDate(reactivation.previousDueDate)
            : null,
          previousBillingAnchorDay: reactivation.previousBillingAnchorDay,
          planId: reactivation.planId,
          planName: reactivation.plan.name,
          amount: reactivation.recurringValue.toString(),
          activationDate: formatBusinessDate(reactivation.activationDate),
          nextDueDate: formatBusinessDate(nextDueDate),
          billingAnchorDay: reactivation.billingAnchorDay,
          durationMonths: reactivation.plan.durationMonths,
        },
        createdByUserId: actorUserId,
      },
    });
  }

  private async advanceClientReferenceAfterRenewalPayment(
    tx: Prisma.TransactionClient,
    receivableId: string,
    actorUserId: string | null,
    options: { receivableWasPending: boolean },
  ) {
    if (!options.receivableWasPending) {
      return;
    }

    const receivable = await tx.receivable.findUnique({
      where: { id: receivableId },
      include: {
        clientReference: { include: { plan: true } },
      },
    });

    if (
      !receivable ||
      receivable.purpose !== 'RENEWAL' ||
      receivable.status !== 'PAGO' ||
      !receivable.clientReference ||
      receivable.clientReferenceId !== receivable.clientReference.id
    ) {
      return;
    }

    const reference = receivable.clientReference;

    if (
      reference.status !== 'ATIVO' ||
      formatBusinessDate(reference.dueDate) !== formatBusinessDate(receivable.dueDate)
    ) {
      return;
    }

    const paidBusinessDate = receivable.paidAt ?? receivable.dueDate;
    const paidAfterCurrentDueDate =
      formatBusinessDate(paidBusinessDate) > formatBusinessDate(reference.dueDate);
    const baseDate = paidAfterCurrentDueDate ? paidBusinessDate : reference.dueDate;
    const anchorDay = paidAfterCurrentDueDate
      ? getBusinessDateDay(paidBusinessDate)
      : reference.billingAnchorDay;
    const nextDueDate = addCalendarMonthsPreservingAnchor(
      baseDate,
      reference.plan.durationMonths,
      anchorDay,
    );

    await tx.clientReference.update({
      where: { id: reference.id },
      data: {
        dueDate: nextDueDate,
        billingAnchorDay: anchorDay,
      },
    });

    await this.receivableCycleService?.ensureCurrentCycleReceivable(reference.id, tx);

    await tx.clientEvent.create({
      data: {
        clientId: receivable.clientId!,
        type: 'CLIENT_RENEWED',
        title: 'Ciclo renovado apos pagamento.',
        description: `Proximo vencimento: ${formatBusinessDate(nextDueDate)}.`,
        metadata: {
          receivableId,
          clientReferenceId: reference.id,
          previousDueDate: formatBusinessDate(receivable.dueDate),
          paidDate: receivable.paidAt ? formatBusinessDate(receivable.paidAt) : null,
          nextDueDate: formatBusinessDate(nextDueDate),
          billingAnchorDay: anchorDay,
          cycleBaseDate: formatBusinessDate(baseDate),
          planId: reference.planId,
          durationMonths: reference.plan.durationMonths,
        },
        createdByUserId: actorUserId,
      },
    });
  }

  private async ensureReceivableExists(id: string) {
    const exists = await this.prisma.receivable.count({ where: { id } });

    if (!exists) {
      throw new NotFoundException('Conta a receber nao encontrada.');
    }
  }

  private ensureWebhookProvider(provider: PaymentProviderCode) {
    if (
      provider !== 'FASTFLOW' &&
      provider !== 'FASTPIX' &&
      provider !== 'FASTPAY' &&
      provider !== 'MERCADO_PAGO'
    ) {
      throw new BadRequestException('Provider de webhook de pagamento nao suportado.');
    }
  }

  private validateUncertainRecoveryReservation(
    intent: Prisma.PaymentIntentGetPayload<object>,
    provider: PaymentProviderCode,
    requestedCredentialId?: string,
  ): UncertainPixRecoveryBlocker[] {
    const blockers: UncertainPixRecoveryBlocker[] = [];
    if (!intent.receivableId || intent.paymentGroupId) {
      blockers.push({
        code: 'INDIVIDUAL_RESERVATION_REQUIRED',
        message: 'Esta recuperacao administrativa aceita somente reserva PIX individual.',
      });
    }
    if (intent.status !== 'CREATED' || intent.providerTransactionId) {
      blockers.push({
        code: 'RESERVATION_NOT_UNCERTAIN',
        message: 'A intencao nao esta em estado de reserva sem resultado confirmado.',
      });
    }
    const phase1Uncertain =
      intent.remoteState === 'RESERVED' ||
      intent.remoteState === 'DISPATCHING' ||
      intent.remoteState === 'UNCERTAIN';
    const legacyMock = intent.provider === 'MOCK' && intent.remoteState === null;
    if (!phase1Uncertain && !legacyMock) {
      blockers.push({
        code: 'RECOVERY_STATE_NOT_SUPPORTED',
        message: 'Estado local nao e elegivel para recuperacao de resultado incerto.',
      });
    }
    if (provider === 'MOCK') {
      blockers.push({
        code: 'EXTERNAL_PROVIDER_REQUIRED',
        message: 'Selecione o provider externo que possui a transacao.',
      });
    }
    if (intent.provider !== 'MOCK' && intent.provider !== provider) {
      blockers.push({
        code: 'RESERVATION_PROVIDER_MISMATCH',
        message: 'Provider informado diverge da identidade reservada.',
      });
    }
    if (intent.provider === 'MOCK' && !requestedCredentialId) {
      blockers.push({
        code: 'LEGACY_CREDENTIAL_REQUIRED',
        message: 'Reserva MOCK legada exige selecao explicita da credencial usada no provider.',
      });
    }
    if (
      intent.provider !== 'MOCK' &&
      (!intent.providerCredentialId ||
        (requestedCredentialId && requestedCredentialId !== intent.providerCredentialId))
    ) {
      blockers.push({
        code: 'PROVIDER_IDENTITY_NOT_PROVEN',
        message: 'A credencial informada nao corresponde a identidade selada na reserva.',
      });
    }
    return blockers;
  }

  private async fetchProviderTransactionWithAccess(
    provider: PaymentProviderCode,
    providerTransactionId: string,
    access: PixProviderCredentialAccess,
  ) {
    if (
      provider !== access.provider ||
      !this.paymentProvider.getPixTransactionWithAccess ||
      !access.credentialId ||
      !access.environment ||
      !access.credentialFingerprint
    ) {
      throw new ConflictException(
        'Provider nao suporta consulta com identidade de credencial comprovada.',
      );
    }
    return this.paymentProvider.getPixTransactionWithAccess(providerTransactionId, access);
  }

  private async validateUncertainRecoveryTransaction(
    intent: Prisma.PaymentIntentGetPayload<object>,
    receivable: {
      amount: Prisma.Decimal;
      payerPhoneNormalized: string | null;
      status: string;
    },
    provider: PaymentProviderCode,
    providerTransactionId: string,
    transaction: PaymentProviderTransaction,
    access: PixProviderCredentialAccess,
    prisma: Pick<Prisma.TransactionClient, 'paymentIntent'> = this.prisma,
  ): Promise<UncertainPixRecoveryBlocker[]> {
    const legacyMock = intent.provider === 'MOCK' && intent.remoteState === null;
    const blockers = this.validateProviderTransactionForReconciliation(
      receivable,
      provider,
      providerTransactionId,
      transaction,
      legacyMock ? null : intent,
      {
        credentialId: access.credentialId!,
        environment: access.environment!,
        credentialFingerprint: access.credentialFingerprint,
        accountIdHash: access.accountIdHash,
        proofExpiresAt: access.proofExpiresAt,
      },
    );
    if (legacyMock && provider === 'MERCADO_PAGO') {
      const identityNotProven = blockers.findIndex(
        (blocker) => blocker.code === 'PROVIDER_IDENTITY_NOT_PROVEN',
      );
      if (identityNotProven >= 0) blockers.splice(identityNotProven, 1);
      try {
        this.validateMercadoPagoTransaction(
          {
            id: intent.id,
            provider,
            providerEnvironment: access.environment,
            providerTransactionId,
            providerExternalReference: transaction.externalReference ?? null,
            providerCredentialId: access.credentialId,
            providerCredentialFingerprint: access.credentialFingerprint,
            providerAccountIdHash: access.accountIdHash,
            providerApplicationId: transaction.providerApplicationId ?? null,
            externalDepixId: transaction.externalDepixId,
            paymentGroupId: null,
            amount: intent.amount,
          },
          transaction,
        );
      } catch (error) {
        blockers.push({
          code: 'MERCADO_PAGO_IDENTITY_MISMATCH',
          message:
            error instanceof Error
              ? error.message
              : 'Identidade da transacao Mercado Pago nao pode ser comprovada.',
        });
      }
    }
    if (
      transaction.providerCredentialId !== access.credentialId ||
      transaction.environment !== access.environment ||
      transaction.providerCredentialFingerprint !== access.credentialFingerprint ||
      (access.accountIdHash && transaction.providerAccountIdHash !== access.accountIdHash)
    ) {
      blockers.push({
        code: 'PROVIDER_CREDENTIAL_MISMATCH',
        message: 'A transacao nao foi comprovada pela credencial e conta selecionadas.',
      });
    }
    if (
      intent.providerExternalReference &&
      transaction.externalReference !== intent.providerExternalReference
    ) {
      blockers.push({
        code: 'EXTERNAL_REFERENCE_MISMATCH',
        message: 'Referencia externa diverge da reserva local.',
      });
    }
    if (transaction.createdAt) {
      const lowerBound = intent.createdAt.getTime() - 15 * 60_000;
      const upperBase = intent.expiresAt?.getTime() ?? intent.createdAt.getTime() + 30 * 60_000;
      const upperBound = upperBase + 24 * 60 * 60_000;
      if (
        transaction.createdAt.getTime() < lowerBound ||
        transaction.createdAt.getTime() > upperBound
      ) {
        blockers.push({
          code: 'TRANSACTION_DATE_MISMATCH',
          message: 'Data externa esta fora da janela segura da reserva local.',
        });
      }
    }
    const localPhone = receivable.payerPhoneNormalized?.replace(/\D/g, '') || null;
    const externalPhone = transaction.payerPhone?.replace(/\D/g, '') || null;
    if (localPhone && externalPhone && localPhone !== externalPhone) {
      blockers.push({
        code: 'PAYER_MISMATCH',
        message: 'Pagador retornado pelo provider diverge da reserva local.',
      });
    }
    const existing = await prisma.paymentIntent.findFirst({
      where: { provider, providerTransactionId },
    });
    if (existing && existing.id !== intent.id) {
      blockers.push({
        code: 'TRANSACTION_ALREADY_LINKED',
        message: 'Transacao externa ja pertence a outra intencao local.',
      });
    }
    return this.uniquePixRecoveryBlockers(blockers);
  }

  private uniquePixRecoveryBlockers(blockers: UncertainPixRecoveryBlocker[]) {
    return blockers.filter(
      (blocker, index) =>
        blockers.findIndex((candidate) => candidate.code === blocker.code) === index,
    );
  }

  private throwUncertainPixRecoveryBlockers(blockers: UncertainPixRecoveryBlocker[]) {
    if (blockers.length > 0) {
      throw new ConflictException(blockers[0]!.message);
    }
  }

  private pixRecoveryExternalSnapshot(transaction: PaymentProviderTransaction | null) {
    if (!transaction) return { found: false };
    return {
      found: true,
      provider: transaction.provider,
      providerTransactionId: transaction.providerTransactionId,
      status: transaction.status,
      externalStatus: transaction.externalStatus,
      amount: transaction.amount.toFixed(2),
      externalReference: transaction.externalReference ?? null,
      environment: transaction.environment ?? null,
      providerCredentialId: transaction.providerCredentialId ?? null,
      providerCredentialFingerprint: transaction.providerCredentialFingerprint ?? null,
      providerAccountIdHash: transaction.providerAccountIdHash ?? null,
      createdAt: transaction.createdAt?.toISOString() ?? null,
      paidAt: transaction.paidAt?.toISOString() ?? null,
      expiresAt: transaction.expiresAt?.toISOString() ?? null,
      payerPhone: transaction.payerPhone ?? null,
      hasPixCopyPaste: Boolean(transaction.pixCopyPaste),
      hasQrCodeData: Boolean(transaction.qrCodeData),
    };
  }

  private pixRecoveryProofHash(value: Record<string, unknown>) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  private presentUncertainPixRecoveryReview(
    review: {
      id: string;
      status: string;
      expiresAt: Date;
      proofHash: string;
      credentialId: string | null;
      environment: PaymentProviderEnvironment | null;
    },
    intent: Prisma.PaymentIntentGetPayload<object> & {
      receivable: { id: string; status: string; amount: Prisma.Decimal } | null;
    },
    transaction: PaymentProviderTransaction | null,
    blockers: UncertainPixRecoveryBlocker[],
  ) {
    const historicalOnly = intent.receivable?.status === 'PAGO';
    return {
      reviewId: review.id,
      adoptable: review.status === 'PREVIEWED' && blockers.length === 0,
      status: review.status,
      expiresAt: review.expiresAt.toISOString(),
      proofHash: review.proofHash,
      paymentIntentId: intent.id,
      provider: transaction?.provider ?? intent.provider,
      providerTransactionId: transaction?.providerTransactionId ?? null,
      credentialId: review.credentialId,
      environment: review.environment,
      historicalOnly,
      receivable: intent.receivable
        ? {
            id: intent.receivable.id,
            status: intent.receivable.status,
            amount: intent.receivable.amount.toFixed(2),
          }
        : null,
      external: transaction ? this.pixRecoveryExternalSnapshot(transaction) : null,
      blockers,
      impact: historicalOnly
        ? [
            'Vincular a transacao somente ao historico',
            'Nao criar baixa, beneficio, renovacao, reativacao ou envio automatico',
          ]
        : transaction?.status === 'PAID'
          ? ['Vincular a transacao', 'Executar exclusivamente a baixa idempotente existente']
          : ['Vincular a transacao existente', 'Nao criar nova cobranca externa'],
    };
  }

  private async acquirePixRecoveryTransactionLock(
    tx: Prisma.TransactionClient,
    provider: PaymentProviderCode,
    providerTransactionId: string,
  ) {
    const executable = tx as Prisma.TransactionClient & {
      $executeRawUnsafe?: (query: string, ...values: unknown[]) => Promise<unknown>;
    };
    await executable.$executeRawUnsafe?.(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      `pix:recovery:${provider}:${providerTransactionId}`,
    );
  }

  private async inspectReceivableForPixReconciliation(
    tx: Pick<Prisma.TransactionClient, 'receivable' | 'paymentIntent'>,
    receivableId: string,
    provider: PaymentProviderCode,
    providerTransactionId: string,
  ) {
    const blockers: PixReconciliationBlocker[] = [];
    const receivable = await tx.receivable.findUnique({
      where: { id: receivableId },
      include: {
        client: true,
        clientReference: { include: { plan: true } },
        financialCategory: true,
        renewal: true,
        paymentTransaction: true,
        paymentIntents: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!receivable) {
      throw new NotFoundException('Conta a receber nao encontrada.');
    }

    if (receivable.status === 'PAGO') {
      blockers.push({
        code: 'RECEIVABLE_ALREADY_PAID',
        message: 'Conta a receber ja esta paga.',
      });
    }

    if (receivable.status === 'CANCELADO') {
      blockers.push({
        code: 'RECEIVABLE_CANCELED',
        message: 'Conta a receber cancelada nao pode receber reconciliacao PIX.',
      });
    }

    const sameTransaction = await tx.paymentIntent.findFirst({
      where: { provider, providerTransactionId },
    });

    if (sameTransaction) {
      blockers.push({
        code: 'ALREADY_RECONCILED',
        message: 'Ja existe intencao local para esta transacao do provider.',
      });
    }

    const activeIntent = await this.findActivePixForReceivables(tx, [receivableId]);

    const unknownReservation =
      activeIntent?.status === 'CREATED' && !activeIntent.providerTransactionId
        ? activeIntent
        : null;

    if (unknownReservation && unknownReservation.provider !== provider) {
      blockers.push({
        code: 'RESERVATION_PROVIDER_MISMATCH',
        message: 'Provider informado diverge da reserva local de resultado incerto.',
      });
    }

    if (activeIntent && !unknownReservation) {
      blockers.push({
        code: 'ACTIVE_INTENT_EXISTS',
        message: 'Ja existe PIX ativo para esta conta a receber.',
      });
    }

    return { receivable, blockers, unknownReservation };
  }

  private async inspectReceivableForPixReplacement(
    tx: Pick<Prisma.TransactionClient, 'receivable' | 'paymentIntent'>,
    receivableId: string,
  ) {
    const blockers: PixReplacementBlocker[] = [];
    const receivable = await tx.receivable.findUnique({
      where: { id: receivableId },
      include: {
        client: true,
        clientReference: { include: { plan: true } },
        renewal: true,
        paymentTransaction: true,
        paymentIntents: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
      },
    });

    if (!receivable) {
      throw new NotFoundException('Conta a receber nao encontrada.');
    }

    if (receivable.status === 'PAGO') {
      blockers.push({
        code: 'RECEIVABLE_ALREADY_PAID',
        message: 'Conta a receber ja esta paga.',
      });
    }

    if (receivable.status === 'CANCELADO') {
      blockers.push({
        code: 'RECEIVABLE_CANCELED',
        message: 'Conta a receber cancelada nao pode gerar novo PIX.',
      });
    }

    const currentIntent = this.findCurrentReceivablePixIntent(receivable.paymentIntents);

    if (!currentIntent) {
      blockers.push({
        code: 'NO_WAITING_PAYMENT_INTENT',
        message: 'Nao existe PIX aguardando pagamento elegivel para substituicao.',
      });
    } else {
      if (currentIntent.paymentGroupId) {
        blockers.push({
          code: 'GROUPED_PIX_NOT_SUPPORTED',
          message: 'PIX agrupado nao pode ser substituido individualmente nesta fase.',
        });
      }

      if (currentIntent.status !== 'WAITING_PAYMENT') {
        blockers.push({
          code: 'INTENT_STATUS_NOT_SUPPORTED',
          message: 'Apenas PIX com status WAITING_PAYMENT pode ser substituido nesta fase.',
        });
      }
    }

    const activeIntent = await this.findActivePixForReceivables(tx, [receivableId]);

    if (activeIntent?.paymentGroupId) {
      blockers.push({
        code: 'GROUPED_PIX_NOT_SUPPORTED',
        message: 'Ja existe PIX agrupado ativo para esta conta.',
      });
    }

    if (activeIntent && currentIntent && activeIntent.id !== currentIntent.id) {
      blockers.push({
        code: 'ACTIVE_INTENT_CONFLICT',
        message: 'Existe outro PIX ativo para esta conta.',
      });
    }

    return { receivable, currentIntent, blockers };
  }

  private async findPaymentIntentIdByPixCreationEvent(
    tx: Pick<Prisma.TransactionClient, 'clientEvent'>,
    clientId: string,
    metadataKey: 'idempotencyKey' | 'paymentIntentId',
    metadataValue: string,
  ) {
    const event = await tx.clientEvent.findFirst({
      where: {
        clientId,
        type: 'PIX_PAYMENT_INTENT_CREATED',
        metadata: { path: [metadataKey], equals: metadataValue },
      },
    });
    const metadata =
      typeof event?.metadata === 'object' && event.metadata !== null
        ? (event.metadata as Record<string, unknown>)
        : null;

    return typeof metadata?.paymentIntentId === 'string' ? metadata.paymentIntentId : null;
  }

  private async findPaymentIntentIdByReceivableAuditEvent(
    tx: Pick<Prisma.TransactionClient, 'receivableAuditEvent'>,
    receivableId: string,
    eventType: 'PIX_CREATED' | 'PIX_REPLACED',
    metadataKey: 'idempotencyKey' | 'paymentIntentId',
    metadataValue: string,
  ) {
    const event = await tx.receivableAuditEvent.findFirst({
      where: {
        receivableId,
        eventType,
        metadata: { path: [metadataKey], equals: metadataValue },
      },
    });
    const metadata =
      typeof event?.metadata === 'object' && event.metadata !== null
        ? (event.metadata as Record<string, unknown>)
        : null;

    return typeof metadata?.paymentIntentId === 'string' ? metadata.paymentIntentId : null;
  }

  private findCurrentReceivablePixIntent(intents: Array<Prisma.PaymentIntentGetPayload<object>>) {
    return (
      [...intents]
        .filter(
          (intent) =>
            intent.receivableId &&
            !intent.paymentGroupId &&
            activePixStatuses.includes(intent.status),
        )
        .sort((left, right) => {
          const createdDiff = right.createdAt.getTime() - left.createdAt.getTime();
          return createdDiff || right.id.localeCompare(left.id);
        })[0] ?? null
    );
  }

  private presentPixReplacementPreview(
    inspection: Awaited<ReturnType<FinanceService['inspectReceivableForPixReplacement']>>,
    provider: PaymentProviderCode,
  ) {
    const { receivable, currentIntent, blockers } = inspection;

    return {
      replaceable: blockers.length === 0,
      provider,
      receivable: {
        id: receivable.id,
        clientId: receivable.clientId,
        clientName: receivable.client?.name ?? receivable.payerName ?? '',
        status: receivable.status,
        amount: receivable.amount.toFixed(2),
        paidAt: receivable.paidAt ? formatBusinessDate(receivable.paidAt) : null,
      },
      currentIntent: currentIntent ? this.presentPaymentIntent(currentIntent) : null,
      warning:
        'Um novo PIX sera criado para esta cobranca. O PIX atual continuara registrado no historico e podera continuar existindo no provedor.',
      impact:
        blockers.length === 0
          ? [
              'Criar uma nova tentativa de PIX',
              'Marcar somente o status local da tentativa anterior como SUPERSEDED',
              'Preservar externalStatus e dados historicos do PIX anterior',
              'Nao criar FinancialTransaction',
              'Nao baixar a conta a receber',
            ]
          : ['Nenhuma alteracao sera aplicada enquanto houver bloqueios.'],
      blockers,
    };
  }

  private throwPixReplacementBlockers(blockers: PixReplacementBlocker[]) {
    if (blockers.length === 0) return;

    throw new ConflictException(blockers.map((blocker) => blocker.message).join(' '));
  }

  private async validateProviderTransactionForReplacementRecovery(
    receivable: Pick<ReceivableWithRelations, 'amount'>,
    currentIntent: Prisma.PaymentIntentGetPayload<object>,
    provider: PaymentProviderCode,
    providerTransactionId: string,
    transaction: PaymentProviderTransaction | null,
    alreadyExists: boolean,
  ) {
    const blockers: PixReplacementBlocker[] = [];

    if (alreadyExists) {
      blockers.push({
        code: 'ALREADY_RECOVERED',
        message: 'Ja existe intencao local para esta transacao do provider.',
      });
      return blockers;
    }

    if (!transaction) {
      blockers.push({
        code: 'PROVIDER_TRANSACTION_NOT_FOUND',
        message: 'Provider nao retornou a transacao informada.',
      });
      return blockers;
    }

    if (currentIntent.providerTransactionId === providerTransactionId) {
      blockers.push({
        code: 'SAME_TRANSACTION',
        message: 'A transacao informada ja e o PIX atual da conta.',
      });
    }

    const credentialIdentity = await this.resolvePixRecoveryCredentialIdentity(provider);
    blockers.push(
      ...this.validateProviderTransactionForReconciliation(
        receivable,
        provider,
        providerTransactionId,
        transaction,
        currentIntent,
        credentialIdentity,
      ),
    );

    if (['EXPIRED', 'CANCELED', 'FAILED', 'REFUNDED'].includes(transaction.status)) {
      blockers.push({
        code: 'TERMINAL_STATUS_NOT_RECOVERABLE',
        message: 'Transacao externa terminal nao sera recuperada como substituicao operacional.',
      });
    }

    return blockers;
  }

  private presentPixReplacementRecoveryPreview(input: {
    inspection: Awaited<ReturnType<FinanceService['inspectReceivableForPixReplacement']>>;
    provider: PaymentProviderCode;
    providerTransactionId: string;
    transaction: PaymentProviderTransaction | null;
    blockers: PixReplacementBlocker[];
  }) {
    const { inspection, transaction } = input;

    return {
      recoverable: input.blockers.length === 0,
      provider: input.provider,
      providerTransactionId: input.providerTransactionId,
      receivable: {
        id: inspection.receivable.id,
        clientId: inspection.receivable.clientId!,
        clientName: inspection.receivable.client!.name,
        status: inspection.receivable.status,
        amount: this.formatDecimal(inspection.receivable.amount),
        paidAt: inspection.receivable.paidAt?.toISOString() ?? null,
      },
      currentIntent: inspection.currentIntent
        ? this.presentPaymentIntent(inspection.currentIntent)
        : null,
      expectedCurrentIntentId: inspection.currentIntent?.id ?? null,
      external: transaction
        ? {
            provider: transaction.provider,
            providerTransactionId: transaction.providerTransactionId,
            status: transaction.status,
            externalStatus: transaction.externalStatus,
            amount: this.formatDecimal(transaction.amount),
            expiresAt: transaction.expiresAt?.toISOString() ?? null,
            paidAt: transaction.paidAt?.toISOString() ?? null,
            hasPixCopyPaste: Boolean(transaction.pixCopyPaste),
            hasQrCodeData: Boolean(transaction.qrCodeData),
            externalDepixId: transaction.externalDepixId,
            blockchainTxId: transaction.blockchainTxId,
          }
        : null,
      impact:
        input.blockers.length === 0 && transaction
          ? [
              'Marcar o PIX atual como SUPERSEDED',
              'Criar PaymentIntent local para a transacao externa existente',
              transaction.status === 'PAID'
                ? 'Processar pagamento pela regra financeira existente'
                : 'Manter Receivable PENDENTE',
              'Nao criar PIX novo',
              'Nao cancelar PIX no provider',
            ]
          : ['Nenhuma alteracao sera aplicada enquanto houver bloqueios.'],
      blockers: input.blockers,
      warning:
        'Esta acao recupera um PIX que ja foi criado no provedor durante uma substituicao que nao foi concluida localmente. Nenhum novo PIX sera criado.',
    };
  }

  private async fetchProviderTransaction(
    provider: PaymentProviderCode,
    providerTransactionId: string,
  ) {
    if (!this.paymentProvider.getPixTransaction) {
      throw new ConflictException('Provider atual nao suporta consulta completa de transacao PIX.');
    }

    return this.paymentProvider.getPixTransaction(providerTransactionId, provider);
  }

  private async resolvePixRecoveryCredentialIdentity(
    provider: PaymentProviderCode,
    prisma: Pick<Prisma.TransactionClient, 'paymentProviderCredential'> = this.prisma,
  ): Promise<PixRecoveryCredentialIdentity | null> {
    if (provider === 'MOCK') return null;

    if (provider === 'MERCADO_PAGO') {
      const access = await this.paymentCredentials.getActiveMercadoPagoAccess();
      return {
        credentialId: access.credentialId,
        environment: access.environment,
        credentialFingerprint: access.credentialFingerprint,
        accountIdHash: access.accountIdHash,
        proofExpiresAt: access.proofExpiresAt,
      };
    }

    const credential = await prisma.paymentProviderCredential.findFirst({
      where: { provider, active: true, companyId: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, environment: true },
    });

    if (!credential) {
      throw new ConflictException(
        'Identidade da credencial do provider nao pode ser comprovada. Revise manualmente antes de reconciliar.',
      );
    }

    return {
      credentialId: credential.id,
      environment: credential.environment,
      credentialFingerprint: null,
      accountIdHash: null,
      proofExpiresAt: null,
    };
  }

  private validateProviderTransactionForReconciliation(
    receivable: Pick<ReceivableWithRelations, 'amount'>,
    provider: PaymentProviderCode,
    providerTransactionId: string,
    transaction: PaymentProviderTransaction,
    expectedIntent?: Prisma.PaymentIntentGetPayload<object> | null,
    credentialIdentity?: PixRecoveryCredentialIdentity | null,
  ) {
    const blockers: PixReconciliationBlocker[] = [];

    if (transaction.provider !== provider) {
      blockers.push({
        code: 'PROVIDER_MISMATCH',
        message: 'Provider retornado nao corresponde ao provider solicitado.',
      });
    }

    if (transaction.providerTransactionId !== providerTransactionId) {
      blockers.push({
        code: 'TRANSACTION_ID_MISMATCH',
        message: 'ID retornado pelo provider nao corresponde ao ID solicitado.',
      });
    }

    if (!transaction.amount.equals(receivable.amount)) {
      blockers.push({
        code: 'AMOUNT_MISMATCH',
        message: 'Valor retornado pelo provider nao corresponde ao valor da conta a receber.',
      });
    }

    if (
      provider !== 'MERCADO_PAGO' &&
      !this.isKnownExternalPaymentStatus(transaction.externalStatus, transaction.status)
    ) {
      blockers.push({
        code: 'UNKNOWN_PROVIDER_STATUS',
        message: 'Status externo desconhecido. Reconciliacao bloqueada.',
      });
    }

    if (provider === 'MERCADO_PAGO' && !expectedIntent) {
      blockers.push({
        code: 'PROVIDER_IDENTITY_NOT_PROVEN',
        message:
          'Mercado Pago exige uma reserva local com prova de ambiente e conta antes da reconciliacao.',
      });
    }

    if (transaction.status === 'WAITING_PAYMENT' && !transaction.pixCopyPaste) {
      blockers.push({
        code: 'MISSING_PIX_PAYLOAD',
        message: 'Provider nao retornou copia-e-cola PIX para uma transacao pendente.',
      });
    }

    if (expectedIntent) {
      blockers.push(
        ...this.validatePixRecoveryIdentity(
          expectedIntent,
          provider,
          transaction,
          credentialIdentity ?? null,
        ),
      );
    }

    return blockers;
  }

  private validatePixRecoveryIdentity(
    expectedIntent: Prisma.PaymentIntentGetPayload<object>,
    provider: PaymentProviderCode,
    transaction: PaymentProviderTransaction,
    credentialIdentity: PixRecoveryCredentialIdentity | null,
  ): PixReconciliationBlocker[] {
    if (provider === 'MOCK') return [];

    if (expectedIntent.provider !== provider) {
      return [
        {
          code: 'RESERVATION_PROVIDER_MISMATCH',
          message: 'Provider informado diverge da reserva local de resultado incerto.',
        },
      ];
    }

    if (
      !credentialIdentity ||
      !expectedIntent.providerCredentialId ||
      !expectedIntent.providerEnvironment
    ) {
      return [
        {
          code: 'PROVIDER_IDENTITY_NOT_PROVEN',
          message:
            'Ambiente e conta do provider nao podem ser comprovados para esta reserva. Revise manualmente antes de reconciliar.',
        },
      ];
    }

    if (
      credentialIdentity.credentialId !== expectedIntent.providerCredentialId ||
      credentialIdentity.environment !== expectedIntent.providerEnvironment
    ) {
      return [
        {
          code: 'PROVIDER_CREDENTIAL_MISMATCH',
          message: 'Credencial ou ambiente ativo diverge da identidade registrada na reserva PIX.',
        },
      ];
    }

    if (provider !== 'MERCADO_PAGO') return [];

    if (
      transaction.status === 'WAITING_PAYMENT' &&
      !['action_required', 'processing', 'created'].includes(
        transaction.orderStatus?.toLowerCase() ?? '',
      )
    ) {
      return [
        {
          code: 'MERCADO_PAGO_STATUS_MISMATCH',
          message: 'Status pendente da order Mercado Pago divergente.',
        },
      ];
    }

    try {
      this.validateMercadoPagoTransaction(
        {
          id: expectedIntent.id,
          provider: expectedIntent.provider,
          providerEnvironment: expectedIntent.providerEnvironment,
          providerTransactionId: transaction.providerTransactionId,
          providerExternalReference: expectedIntent.providerExternalReference,
          providerCredentialId: expectedIntent.providerCredentialId,
          providerCredentialFingerprint: expectedIntent.providerCredentialFingerprint,
          providerAccountIdHash: expectedIntent.providerAccountIdHash,
          providerApplicationId: transaction.providerApplicationId ?? null,
          externalDepixId: transaction.externalDepixId,
          paymentGroupId: expectedIntent.paymentGroupId,
          amount: expectedIntent.amount,
        },
        transaction,
      );
    } catch (error) {
      return [
        {
          code: 'MERCADO_PAGO_IDENTITY_MISMATCH',
          message:
            error instanceof Error
              ? error.message
              : 'Identidade da transacao Mercado Pago nao pode ser comprovada.',
        },
      ];
    }

    return [];
  }

  private throwPixReconciliationBlockers(blockers: PixReconciliationBlocker[]) {
    if (blockers.length > 0) {
      throw new ConflictException(blockers[0]!.message);
    }
  }

  private presentPixReconciliationPreview(input: {
    receivable: ReceivableWithRelations;
    provider: PaymentProviderCode;
    providerTransactionId: string;
    transaction: PaymentProviderTransaction | null;
    blockers: PixReconciliationBlocker[];
  }) {
    return {
      adoptable: input.blockers.length === 0,
      provider: input.provider,
      providerTransactionId: input.providerTransactionId,
      receivable: {
        id: input.receivable.id,
        clientId: input.receivable.clientId!,
        clientName: input.receivable.client!.name,
        status: input.receivable.status,
        amount: this.formatDecimal(input.receivable.amount),
        paidAt: input.receivable.paidAt?.toISOString() ?? null,
      },
      external: input.transaction
        ? {
            provider: input.transaction.provider,
            providerTransactionId: input.transaction.providerTransactionId,
            status: input.transaction.status,
            externalStatus: input.transaction.externalStatus,
            amount: this.formatDecimal(input.transaction.amount),
            expiresAt: input.transaction.expiresAt?.toISOString() ?? null,
            paidAt: input.transaction.paidAt?.toISOString() ?? null,
            hasPixCopyPaste: Boolean(input.transaction.pixCopyPaste),
            hasQrCodeData: Boolean(input.transaction.qrCodeData),
            externalDepixId: input.transaction.externalDepixId,
            blockchainTxId: input.transaction.blockchainTxId,
          }
        : null,
      impact: this.describePixReconciliationImpact(input.transaction),
      blockers: input.blockers,
      warning:
        'Esta acao vinculara ao CRM um PIX que ja existe no provedor. Nenhum novo PIX sera criado.',
    };
  }

  private describePixReconciliationImpact(transaction: PaymentProviderTransaction | null) {
    if (!transaction) return [];
    if (transaction.status === 'PAID') {
      return [
        'Criar PaymentIntent local',
        'Processar pagamento pela regra financeira existente',
        'Baixar Receivable',
        'Criar uma FinancialTransaction se ainda nao existir',
      ];
    }
    if (transaction.status === 'EXPIRED') {
      return [
        'Criar PaymentIntent historico EXPIRED',
        'Manter Receivable PENDENTE',
        'Nao criar PIX novo',
        'Nao criar FinancialTransaction',
      ];
    }
    return [
      'Criar PaymentIntent local',
      'Manter Receivable PENDENTE',
      'Nao criar PIX novo',
      'Nao criar FinancialTransaction',
    ];
  }

  private normalizeExternalTransactionId(value: string) {
    const normalized = this.stringFrom(value)?.trim();

    if (!normalized) {
      throw new BadRequestException('Transaction ID do provider e obrigatorio.');
    }

    return normalized;
  }

  private normalizeCreatedProviderTransactionId(value: unknown) {
    const normalized = this.stringFrom(value)?.trim();

    if (!normalized) {
      throw new ConflictException('Provider retornou PIX sem transaction ID valido.');
    }

    return normalized;
  }

  private isKnownExternalPaymentStatus(externalStatus: string | null, status: PaymentIntentStatus) {
    if (status === 'PAID' || status === 'EXPIRED' || status === 'CANCELED') return true;
    if (status === 'REFUNDED' || status === 'FAILED') return true;
    if (status !== 'WAITING_PAYMENT') return false;

    const normalized = externalStatus?.trim().toLowerCase();
    return normalized === 'pending' || normalized === 'approved' || normalized === 'under_review';
  }

  private async processMercadoPagoWebhook(
    signature: string | undefined,
    payload: unknown,
    metadata: PaymentWebhookRequestMetadata,
  ) {
    const requestId = metadata.requestId?.trim();
    const orderId = metadata.dataId?.trim();
    const topic = metadata.topic?.trim().toLowerCase();

    if (!requestId || !orderId || topic !== 'order') {
      throw new BadRequestException('Webhook Mercado Pago sem identificadores obrigatorios.');
    }

    const webhookAccess = await this.getConfiguredWebhookAccess('MERCADO_PAGO');
    const verifiedSignature = this.verifyMercadoPagoWebhookSignature(
      signature,
      requestId,
      orderId,
      webhookAccess.secret,
    );

    const body = this.asRecord(payload);
    const data = this.asRecord(body?.data);
    const payloadOrderId = this.stringFrom(data?.id)?.trim();
    const payloadType = this.stringFrom(body?.type)?.trim().toLowerCase();
    const action = this.stringFrom(body?.action)?.trim().toLowerCase();
    const liveMode = body?.live_mode;
    const expectedEnvironment = this.currentMercadoPagoEnvironment();

    if (
      !body ||
      payloadOrderId !== orderId ||
      payloadType !== 'order' ||
      !action?.startsWith('order.')
    ) {
      throw new BadRequestException('Payload de webhook Mercado Pago invalido.');
    }

    if (typeof liveMode === 'boolean' && liveMode !== (expectedEnvironment === 'PRODUCTION')) {
      throw new BadRequestException('Ambiente do webhook Mercado Pago divergente.');
    }

    const intent = await this.prisma.paymentIntent.findFirst({
      where: { provider: 'MERCADO_PAGO', providerTransactionId: orderId },
    });

    if (!intent) {
      if (webhookAccess.access.environment !== expectedEnvironment) {
        throw new ConflictException(
          'Credencial do webhook Mercado Pago pertence a outro ambiente.',
        );
      }
      await this.persistOrphanWebhook({
        provider: 'MERCADO_PAGO',
        access: webhookAccess.access,
        requestId,
        providerTransactionId: orderId,
        externalStatus: action,
        eventKey: `mercado-pago:${action}`,
        signatureDigest: verifiedSignature.signatureDigest,
        snapshot: {
          action,
          liveMode: typeof liveMode === 'boolean' ? liveMode : null,
          topic: payloadType,
        },
      });
      return { accepted: true, orphaned: true };
    }

    if (intent.paymentGroupId) {
      throw new ConflictException('Mercado Pago agrupado nao esta habilitado nesta fase.');
    }

    if (intent.providerEnvironment !== expectedEnvironment) {
      throw new ConflictException('Ambiente da intencao Mercado Pago divergente.');
    }

    if (expectedEnvironment !== 'TEST') {
      throw new ConflictException(
        'Liquidacao Mercado Pago PRODUCTION bloqueada ate homologacao especifica.',
      );
    }

    const credentialAccess = webhookAccess.access;

    if (
      credentialAccess.environment !== 'TEST' ||
      credentialAccess.credentialId !== intent.providerCredentialId ||
      credentialAccess.credentialFingerprint !== intent.providerCredentialFingerprint ||
      credentialAccess.accountIdHash !== intent.providerAccountIdHash
    ) {
      throw new ConflictException('Prova de ambiente TEST Mercado Pago invalida ou expirada.');
    }

    const deliveryIdentity: MercadoPagoWebhookDeliveryIdentity = {
      accountIdHash: credentialAccess.accountIdHash!,
      environment: 'TEST',
      paymentIntentId: intent.id,
      requestId,
      resourceId: orderId,
      signatureDigest: verifiedSignature.signatureDigest,
      signatureTimestamp: BigInt(verifiedSignature.timestampMilliseconds),
    };
    const delivery = await this.reserveMercadoPagoWebhookDelivery(deliveryIdentity);

    if (delivery.status === 'COMPLETED') {
      return this.prisma.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
    }

    if (delivery.status !== 'PROCESSING') {
      throw new ConflictException('Webhook Mercado Pago ja esta em processamento.');
    }

    try {
      const transaction = await this.fetchProviderTransaction('MERCADO_PAGO', orderId);
      this.validateMercadoPagoTransaction(intent, transaction);
      const settled = await this.applyProviderStatus(intent.id, transaction, null);
      const eventKey = `mercado-pago:${action}`;

      try {
        await this.prisma.paymentWebhookEvent.create({
          data: {
            provider: 'MERCADO_PAGO',
            providerTransactionId: orderId,
            status: transaction.externalStatus ?? transaction.status,
            eventKey,
            paymentIntentId: intent.id,
          },
        });
      } catch (error) {
        if (!this.isUniqueConstraint(error)) throw error;
      }

      await this.completeMercadoPagoWebhookDelivery(delivery.id);
      return settled;
    } catch (error) {
      await this.failMercadoPagoWebhookDelivery(delivery.id, error);
      throw error;
    }
  }

  private async reserveMercadoPagoWebhookDelivery(identity: MercadoPagoWebhookDeliveryIdentity) {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + this.mercadoPagoWebhookLeaseMs());

    return this.prisma.$transaction(async (transaction) => {
      await transaction.paymentWebhookDelivery.upsert({
        where: {
          provider_environment_accountIdHash_requestId_resourceId: {
            provider: 'MERCADO_PAGO',
            environment: identity.environment,
            accountIdHash: identity.accountIdHash,
            requestId: identity.requestId,
            resourceId: identity.resourceId,
          },
        },
        create: {
          provider: 'MERCADO_PAGO',
          environment: identity.environment,
          accountIdHash: identity.accountIdHash,
          requestId: identity.requestId,
          resourceId: identity.resourceId,
          signatureTimestamp: identity.signatureTimestamp,
          signatureDigest: identity.signatureDigest,
          paymentIntentId: identity.paymentIntentId,
          status: 'RECEIVED',
        },
        update: {},
      });

      const claimed = await transaction.paymentWebhookDelivery.updateMany({
        where: {
          provider: 'MERCADO_PAGO',
          environment: identity.environment,
          accountIdHash: identity.accountIdHash,
          requestId: identity.requestId,
          resourceId: identity.resourceId,
          paymentIntentId: identity.paymentIntentId,
          OR: [
            { status: { in: ['RECEIVED', 'FAILED'] } },
            { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
          ],
        },
        data: {
          status: 'PROCESSING',
          attemptCount: { increment: 1 },
          signatureTimestamp: identity.signatureTimestamp,
          signatureDigest: identity.signatureDigest,
          leaseExpiresAt,
          lastErrorCode: null,
          lastErrorAt: null,
        },
      });

      const delivery = await transaction.paymentWebhookDelivery.findFirstOrThrow({
        where: {
          provider: 'MERCADO_PAGO',
          environment: identity.environment,
          accountIdHash: identity.accountIdHash,
          requestId: identity.requestId,
          resourceId: identity.resourceId,
        },
      });

      if (claimed.count === 1) return delivery;
      if (delivery.status === 'COMPLETED') return delivery;

      return { ...delivery, status: 'RECEIVED' as const };
    });
  }

  private async completeMercadoPagoWebhookDelivery(deliveryId: string) {
    const completed = await this.prisma.paymentWebhookDelivery.updateMany({
      where: { id: deliveryId, status: 'PROCESSING' },
      data: {
        status: 'COMPLETED',
        leaseExpiresAt: null,
        completedAt: new Date(),
        lastErrorCode: null,
        lastErrorAt: null,
      },
    });

    if (completed.count !== 1) {
      throw new ConflictException('Lease do webhook Mercado Pago nao esta mais vigente.');
    }
  }

  private async failMercadoPagoWebhookDelivery(deliveryId: string, error: unknown) {
    await this.prisma.paymentWebhookDelivery.updateMany({
      where: { id: deliveryId, status: 'PROCESSING' },
      data: {
        status: 'FAILED',
        leaseExpiresAt: null,
        lastErrorCode: error instanceof Error ? error.constructor.name : 'UnknownError',
        lastErrorAt: new Date(),
      },
    });
  }

  private validateMercadoPagoTransaction(
    intent: {
      id: string;
      provider: PaymentProviderCode;
      providerEnvironment: 'TEST' | 'PRODUCTION' | null;
      providerTransactionId: string | null;
      providerExternalReference: string | null;
      providerCredentialId: string | null;
      providerCredentialFingerprint: string | null;
      providerAccountIdHash: string | null;
      providerApplicationId: string | null;
      externalDepixId: string | null;
      paymentGroupId: string | null;
      amount: Prisma.Decimal;
    },
    transaction: PaymentProviderTransaction,
  ) {
    if (intent.paymentGroupId) {
      throw new ConflictException('Mercado Pago agrupado nao esta habilitado nesta fase.');
    }

    if (
      transaction.provider !== 'MERCADO_PAGO' ||
      intent.provider !== 'MERCADO_PAGO' ||
      transaction.providerTransactionId !== intent.providerTransactionId
    ) {
      throw new ConflictException('Order Mercado Pago nao corresponde a intencao de pagamento.');
    }

    if (
      !transaction.externalDepixId ||
      !intent.externalDepixId ||
      transaction.externalDepixId !== intent.externalDepixId
    ) {
      throw new ConflictException('Payment ID Mercado Pago divergente.');
    }

    if (
      !transaction.externalReference ||
      !intent.providerExternalReference ||
      transaction.externalReference !== intent.providerExternalReference
    ) {
      throw new ConflictException('Referencia externa Mercado Pago divergente.');
    }

    if (!transaction.amount.equals(intent.amount)) {
      throw new ConflictException('Valor da order Mercado Pago divergente.');
    }

    if (transaction.paymentCount !== 1 || !transaction.orderTotalAmount?.equals(intent.amount)) {
      throw new ConflictException('Total da order Mercado Pago divergente.');
    }

    if (
      transaction.status === 'PAID' &&
      (!transaction.orderTotalPaidAmount?.equals(intent.amount) ||
        transaction.orderStatus?.toLowerCase() !== 'processed' ||
        transaction.orderStatusDetail?.toLowerCase() !== 'accredited' ||
        transaction.paymentStatus?.toLowerCase() !== 'processed' ||
        transaction.paymentStatusDetail?.toLowerCase() !== 'accredited')
    ) {
      throw new ConflictException('Confirmacao canonica da order Mercado Pago divergente.');
    }

    if (transaction.currency !== 'BRL') {
      throw new ConflictException('Moeda da order Mercado Pago divergente.');
    }

    if (transaction.countryCode !== 'BRA') {
      throw new ConflictException('Pais da order Mercado Pago divergente.');
    }

    if (
      transaction.environment !== this.currentMercadoPagoEnvironment() ||
      intent.providerEnvironment !== transaction.environment
    ) {
      throw new ConflictException('Ambiente da order Mercado Pago divergente.');
    }

    if (intent.providerEnvironment !== 'TEST') {
      throw new ConflictException(
        'Liquidacao Mercado Pago PRODUCTION bloqueada ate homologacao especifica.',
      );
    }

    if (
      !intent.providerCredentialId ||
      !intent.providerCredentialFingerprint ||
      !intent.providerAccountIdHash ||
      !intent.providerApplicationId ||
      !transaction.providerCredentialId ||
      !transaction.providerCredentialFingerprint ||
      !transaction.providerAccountIdHash ||
      !transaction.providerApplicationId ||
      !transaction.environmentProofExpiresAt ||
      transaction.environmentProofExpiresAt <= new Date() ||
      transaction.providerCredentialId !== intent.providerCredentialId ||
      transaction.providerCredentialFingerprint !== intent.providerCredentialFingerprint ||
      transaction.providerAccountIdHash !== intent.providerAccountIdHash ||
      transaction.providerApplicationId !== intent.providerApplicationId
    ) {
      throw new ConflictException('Prova de ambiente TEST Mercado Pago invalida ou expirada.');
    }

    if (transaction.liveMode === true) {
      throw new ConflictException('Modo da order Mercado Pago divergente.');
    }

    if (
      transaction.paymentMethodId !== 'pix' ||
      transaction.paymentMethodType !== 'bank_transfer'
    ) {
      throw new ConflictException('Meio de pagamento da order Mercado Pago divergente.');
    }
  }

  private verifyMercadoPagoWebhookSignature(
    signature: string | undefined,
    requestId: string,
    dataId: string,
    secret: string,
  ): VerifiedMercadoPagoWebhookSignature {
    const parts = new Map(
      signature
        ?.split(',')
        .map((part) => part.trim().split('=', 2))
        .filter((part): part is [string, string] => part.length === 2) ?? [],
    );
    const timestamp = parts.get('ts');
    const versionOne = parts.get('v1');

    if (
      !timestamp ||
      !/^(?:\d{10}|\d{13})$/.test(timestamp) ||
      !versionOne ||
      !/^[a-fA-F0-9]{64}$/.test(versionOne)
    ) {
      throw new UnauthorizedException('Assinatura do webhook Mercado Pago invalida.');
    }

    const timestampMilliseconds =
      timestamp.length === 10 ? Number(timestamp) * 1_000 : Number(timestamp);
    const now = Date.now();

    if (
      !Number.isSafeInteger(timestampMilliseconds) ||
      timestampMilliseconds > now + this.mercadoPagoWebhookFutureToleranceMs() ||
      timestampMilliseconds < now - this.mercadoPagoWebhookMaxAgeMs()
    ) {
      throw new UnauthorizedException('Timestamp do webhook Mercado Pago invalido ou expirado.');
    }

    const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`;
    const received = Buffer.from(versionOne, 'hex');
    const expected = createHmac('sha256', secret).update(manifest).digest();

    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new UnauthorizedException('Assinatura do webhook Mercado Pago invalida.');
    }

    return {
      signatureDigest: createHash('sha256')
        .update(signature ?? '')
        .digest('hex'),
      timestampMilliseconds,
    };
  }

  private mercadoPagoWebhookMaxAgeMs() {
    return this.configuredMilliseconds('MERCADO_PAGO_WEBHOOK_MAX_AGE_MS', 86_400_000);
  }

  private mercadoPagoWebhookFutureToleranceMs() {
    return this.configuredMilliseconds('MERCADO_PAGO_WEBHOOK_FUTURE_TOLERANCE_MS', 300_000);
  }

  private mercadoPagoWebhookLeaseMs() {
    return this.configuredMilliseconds('MERCADO_PAGO_WEBHOOK_LEASE_MS', 120_000);
  }

  private configuredMilliseconds(key: string, fallback: number) {
    const value = Number(this.config.get<string>(key));
    return Number.isInteger(value) && value >= 1_000 ? value : fallback;
  }

  private currentMercadoPagoEnvironment() {
    return this.config.get<string>('MERCADO_PAGO_ENVIRONMENT') === 'PRODUCTION'
      ? ('PRODUCTION' as const)
      : ('TEST' as const);
  }

  private verifyWebhookSignature(signature: string | undefined, rawBody: Buffer, secret: string) {
    if (!signature?.startsWith('sha256=')) {
      throw new UnauthorizedException('Assinatura do webhook de pagamento invalida.');
    }

    const received = Buffer.from(signature.slice('sha256='.length), 'hex');
    const expected = createHmac('sha256', secret).update(rawBody).digest();

    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new UnauthorizedException('Assinatura do webhook de pagamento invalida.');
    }
  }

  private normalizeWebhookPayload(
    provider: PaymentProviderCode,
    payload: unknown,
  ): PaymentWebhookStatus | IgnoredPaymentWebhook {
    const body = this.asRecord(payload) ?? {};
    const eventName = this.stringFrom(body.event)?.trim().toLowerCase() ?? null;

    if (eventName && !eventName.startsWith('transaction.')) {
      if (
        ignoredPaymentWebhookEvents.some(
          (ignored) => eventName === ignored || eventName.startsWith('withdrawal.'),
        )
      ) {
        return { ignored: true, reason: 'unsupported_payment_event' };
      }

      throw new BadRequestException('Evento de webhook de pagamento nao suportado.');
    }

    if (eventName && !supportedTransactionWebhookEvents.has(eventName)) {
      return { ignored: true, reason: 'unsupported_transaction_event' };
    }

    const rootTransactionId = this.stringFrom(body.transaction_id ?? body.id);
    const rootStatus = this.stringFrom(body.status)?.trim().toLowerCase() ?? null;
    const nestedData = this.asRecord(body.data);
    const data = rootTransactionId || rootStatus ? body : (nestedData ?? body);
    const transactionId = this.stringFrom(data.transaction_id ?? data.id);
    const externalStatus = this.stringFrom(data.status)?.trim().toLowerCase() ?? null;
    const paymentProvider = this.stringFrom(data.payment_provider)?.trim().toLowerCase() ?? null;

    if (!transactionId || !externalStatus) {
      throw new BadRequestException('Webhook de pagamento sem transacao ou status.');
    }

    if (paymentProvider && paymentProvider !== provider.toLowerCase()) {
      throw new BadRequestException('Provider do webhook nao corresponde a rota informada.');
    }

    const eventKey =
      eventName && supportedTransactionWebhookEvents.has(eventName)
        ? eventName
        : `transaction.${externalStatus}`;

    return {
      provider,
      providerTransactionId: transactionId,
      externalStatus,
      externalDepixId: this.stringFrom(data.depix_transaction_id),
      blockchainTxId: this.stringFrom(data.blockchain_tx_id),
      status: this.mapExternalPaymentStatus(externalStatus),
      paidAt: externalStatus === 'paid' ? (this.dateFrom(data.paid_at) ?? new Date()) : null,
      failureCode: null,
      failureMessage: null,
      eventKey,
    };
  }

  private async getConfiguredWebhookAccess(
    provider: PaymentProviderCode,
  ): Promise<AuthenticatedWebhookAccess> {
    try {
      return await this.paymentCredentials.resolveWebhookAccess(provider);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new UnauthorizedException('Webhook de pagamento nao autorizado.');
      }

      throw error;
    }
  }

  private webhookSignatureDigest(signature: string | undefined) {
    return createHash('sha256')
      .update(signature ?? '')
      .digest('hex');
  }

  private webhookRequestIdentity(signature: string | undefined, eventKey: string) {
    return createHash('sha256')
      .update(`${signature ?? ''}:${eventKey}`)
      .digest('hex');
  }

  private async persistOrphanWebhook(input: {
    provider: PaymentProviderCode;
    access: PixProviderCredentialAccess;
    requestId: string;
    providerTransactionId: string;
    externalStatus: string;
    eventKey: string;
    signatureDigest: string;
    snapshot: Prisma.InputJsonValue;
  }) {
    if (
      !input.access.credentialId ||
      !input.access.environment ||
      !input.access.credentialFingerprint ||
      !input.access.accountIdHash
    ) {
      throw new ConflictException('Webhook autenticado sem identidade completa de provider.');
    }

    const correlationFingerprint = createHash('sha256')
      .update(
        [
          input.provider,
          input.access.environment,
          input.access.accountIdHash,
          input.providerTransactionId,
        ].join(':'),
      )
      .digest('hex');

    return this.prisma.paymentOrphanWebhookEvent.upsert({
      where: {
        provider_environment_accountIdHash_providerTransactionId_eventKey: {
          provider: input.provider,
          environment: input.access.environment,
          accountIdHash: input.access.accountIdHash,
          providerTransactionId: input.providerTransactionId,
          eventKey: input.eventKey,
        },
      },
      create: {
        provider: input.provider,
        environment: input.access.environment,
        credentialId: input.access.credentialId,
        credentialFingerprint: input.access.credentialFingerprint,
        accountIdHash: input.access.accountIdHash,
        requestId: input.requestId,
        providerTransactionId: input.providerTransactionId,
        externalStatus: input.externalStatus,
        eventKey: input.eventKey,
        signatureDigest: input.signatureDigest,
        correlationFingerprint,
        sanitizedSnapshot: input.snapshot,
      },
      update: {},
    });
  }

  private mapExternalPaymentStatus(status: string): PaymentIntentStatus {
    if (status === 'paid') return 'PAID';
    if (status === 'expired') return 'EXPIRED';
    if (status === 'cancelled' || status === 'canceled') return 'CANCELED';
    if (status === 'refunded') return 'REFUNDED';
    if (status === 'pending' || status === 'approved' || status === 'under_review') {
      return 'WAITING_PAYMENT';
    }

    return 'WAITING_PAYMENT';
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private stringFrom(value: unknown): string | null {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'bigint') return String(value);
    return null;
  }

  private dateFrom(value: unknown): Date | null {
    const raw = this.stringFrom(value);

    if (!raw) return null;

    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  private ensureManualEditable(transaction: {
    origin: FinancialTransactionOrigin;
    receivableId: string | null;
  }) {
    if (transaction.origin !== 'MANUAL' || transaction.receivableId) {
      throw new ConflictException(
        'Movimentacao originada de conta a receber nao pode ser editada diretamente.',
      );
    }
  }

  private getSummaryRange(query: FinancialSummaryDto) {
    if (query.startDate || query.endDate) {
      const startDate = query.startDate ? parseBusinessDate(query.startDate) : this.monthStart();
      const endDate = query.endDate ? parseBusinessDate(query.endDate) : this.monthEnd(startDate);

      return { startDate, endDate };
    }

    const startDate = this.monthStart();
    return { startDate, endDate: this.monthEnd(startDate) };
  }

  private monthStart(date = new Date()) {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  }

  private monthEnd(date: Date) {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
  }

  private uniqueReceivableIds(receivableIds: string[]) {
    const unique = [...new Set(receivableIds)];

    if (!unique.length) {
      throw new BadRequestException('Selecione ao menos uma conta a receber.');
    }

    return unique;
  }

  private async findGroupedPaymentReceivables(
    tx: Prisma.TransactionClient,
    receivableIds: string[],
  ) {
    const receivables = await tx.receivable.findMany({
      where: { id: { in: receivableIds } },
      include: {
        client: true,
        clientReference: { include: { plan: true } },
        paymentTransaction: true,
      },
    });

    if (receivables.length !== receivableIds.length) {
      throw new NotFoundException('Uma ou mais contas a receber nao foram encontradas.');
    }

    const ordered = receivableIds.map((id) =>
      receivables.find((receivable) => receivable.id === id)!,
    );
    const clientId = ordered[0]!.clientId;

    if (ordered.some((receivable) => receivable.clientId! !== clientId)) {
      throw new ConflictException('Pagamento agrupado permite somente contas do mesmo cliente.');
    }

    const invalid = ordered.find((receivable) => receivable.status !== 'PENDENTE');

    if (invalid) {
      throw new ConflictException('Pagamento agrupado permite somente contas pendentes.');
    }

    const paid = ordered.find((receivable) => receivable.paymentTransaction);

    if (paid) {
      throw new ConflictException('Uma ou mais contas selecionadas ja possuem baixa financeira.');
    }

    return ordered;
  }

  private async acquirePixCreationLocks(tx: Prisma.TransactionClient, receivableIds: string[]) {
    const executable = tx as Prisma.TransactionClient & {
      $executeRawUnsafe?: (query: string, ...values: unknown[]) => Promise<unknown>;
    };

    if (!executable.$executeRawUnsafe) {
      return;
    }

    const orderedReceivableIds = [...new Set(receivableIds)].sort();
    for (const receivableId of orderedReceivableIds) {
      await executable.$executeRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        `pix:receivable:${receivableId}`,
      );
    }
    for (const receivableId of orderedReceivableIds) {
      await executable.$executeRawUnsafe(
        'SELECT c.id FROM clients c JOIN receivables r ON r."clientId" = c.id WHERE r.id = $1::uuid FOR UPDATE OF c',
        receivableId,
      );
    }
  }

  private async acquireManualChargeIdempotencyLock(
    tx: Prisma.TransactionClient,
    idempotencyKey: string,
  ) {
    const executable = tx as Prisma.TransactionClient & {
      $executeRawUnsafe?: (query: string, ...values: unknown[]) => Promise<unknown>;
    };

    await executable.$executeRawUnsafe?.(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      `manual-charge:${idempotencyKey}`,
    );
  }

  private async acquireManualChargeConversationLock(
    tx: Prisma.TransactionClient,
    conversationId: string,
  ) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`manual-charge-conversation:${conversationId}`}, 0))`;
  }

  private async createManualChargeRecord(
    tx: Prisma.TransactionClient,
    dto: CreateManualChargeDto,
    actorUserId: string,
    idempotencyKey: string,
    description: string,
    dueDate: Date,
  ) {
    await this.acquireManualChargeIdempotencyLock(tx, idempotencyKey);
    const existing = await tx.receivable.findFirst({
      where: { purpose: 'MANUAL_CHARGE', manualChargeIdempotencyKey: idempotencyKey },
    });
    if (existing) {
      this.assertManualChargeReplayCompatible(existing, dto, description, dueDate);
      return existing.id;
    }

    const category = await this.ensureActiveCategory(tx, dto.categoryId, 'ENTRADA');
    const payer = await this.resolveManualChargePayer(tx, dto);
    const created = await tx.receivable.create({
      data: {
        purpose: 'MANUAL_CHARGE',
        status: 'PENDENTE',
        description,
        amount: dto.amount,
        dueDate,
        clientId: payer.clientId,
        clientReferenceId: null,
        payerName: payer.payerName,
        payerPhone: payer.payerPhone,
        payerPhoneNormalized: payer.payerPhoneNormalized,
        financialCategoryId: category.id,
        manualChargeIdempotencyKey: idempotencyKey,
      },
    });
    await this.createReceivableAuditEvent(tx, {
      receivableId: created.id,
      eventType: 'MANUAL_CHARGE_CREATED',
      actorUserId,
      payerNameSnapshot: payer.payerName,
      payerPhoneMasked: this.maskPhone(payer.payerPhoneNormalized),
      metadata: {
        amount: dto.amount.toFixed(2),
        dueDate: formatBusinessDate(dueDate),
        categoryId: category.id,
        payerType: dto.payerType,
      },
    });
    return created.id;
  }

  private async loadPresentedManualCharge(receivableId: string) {
    const receivable = await this.prisma.receivable.findUniqueOrThrow({
      where: { id: receivableId },
      include: {
        client: true,
        clientReference: { include: { plan: true } },
        financialCategory: true,
        renewal: true,
        paymentTransaction: true,
        paymentIntents: { orderBy: { createdAt: 'desc' } },
      },
    });
    return this.presentReceivable(receivable);
  }

  private async loadPresentedManualChargeAttempt(attemptId: string) {
    const attempt = await this.prisma.manualChargeConversationAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      include: {
        receivable: {
          include: {
            client: true,
            clientReference: { include: { plan: true } },
            financialCategory: true,
            renewal: true,
            paymentTransaction: true,
            paymentIntents: { orderBy: { createdAt: 'desc' } },
          },
        },
        predecessor: {
          include: {
            receivable: {
              include: {
                client: true,
                clientReference: { include: { plan: true } },
                financialCategory: true,
                renewal: true,
                paymentTransaction: true,
                paymentIntents: { orderBy: { createdAt: 'desc' } },
              },
            },
          },
        },
      },
    });
    return {
      id: attempt.id,
      conversationId: attempt.conversationId,
      status: attempt.status,
      receivable: attempt.receivable ? this.presentReceivable(attempt.receivable) : null,
      previousReceivable: attempt.predecessor?.receivable
        ? this.presentReceivable(attempt.predecessor.receivable)
        : null,
      createdAt: attempt.createdAt,
      updatedAt: attempt.updatedAt,
    };
  }

  private manualChargePayloadFingerprint(
    dto: CreateManualChargeDto,
    description: string,
    dueDate: Date,
  ) {
    const payer =
      dto.payerType === ManualChargePayerType.REGISTERED_CLIENT
        ? { payerType: dto.payerType, clientId: dto.clientId ?? null }
        : {
            payerType: dto.payerType,
            payerName: dto.payerName?.trim() ?? null,
            payerPhone: this.requireExplicitFinancialPhone(dto.payerPhone?.trim() ?? ''),
          };
    return createHash('sha256')
      .update(
        JSON.stringify({
          amount: new Prisma.Decimal(dto.amount).toFixed(2),
          categoryId: dto.categoryId,
          description,
          dueDate: formatBusinessDate(dueDate),
          ...payer,
        }),
      )
      .digest('hex');
  }

  private manualChargeEventMetadata(value: Prisma.JsonValue | null | undefined) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value;
  }

  private manualChargeNextAttemptBlockers(receivable: {
    paymentIntents: Array<{ id: string; status: PaymentIntentStatus }>;
    messageDispatches: Array<{
      id: string;
      status: string;
      errorCode: string | null;
    }>;
  }) {
    const blockers: string[] = [];
    for (const intent of receivable.paymentIntents) {
      if (intent.status === 'CREATED') blockers.push(`PIX_CREATED:${intent.id}`);
    }
    for (const dispatch of receivable.messageDispatches) {
      const safelyFailedBeforeProvider =
        dispatch.status === 'FAILED' && dispatch.errorCode === 'CHAT_PIX_PRE_SEND_FAILED';
      const safelyResolvedNotSent =
        dispatch.status === 'CANCELED' && dispatch.errorCode === 'CHAT_PIX_RESOLVED_NOT_SENT';
      const terminalConfirmed =
        dispatch.status === 'SENT' ||
        (dispatch.status === 'IGNORED' &&
          dispatch.errorCode === 'CHAT_PIX_RESOLVED_CONFIRMED_SENT');
      if (
        !safelyFailedBeforeProvider &&
        !safelyResolvedNotSent &&
        !terminalConfirmed &&
        ['PENDING', 'SCHEDULED', 'PROCESSING', 'FAILED', 'IGNORED'].includes(dispatch.status)
      ) {
        blockers.push(`DISPATCH_${dispatch.status}:${dispatch.id}`);
      }
    }
    return blockers;
  }

  private assertManualChargeReplayCompatible(
    existing: {
      amount: Prisma.Decimal;
      clientId: string | null;
      description: string;
      dueDate: Date;
      financialCategoryId: string | null;
      payerName: string | null;
      payerPhoneNormalized: string | null;
    },
    dto: CreateManualChargeDto,
    description: string,
    dueDate: Date,
  ) {
    const registeredClientMatches =
      dto.payerType === ManualChargePayerType.REGISTERED_CLIENT &&
      Boolean(dto.clientId) &&
      existing.clientId === dto.clientId;
    const guestMatches =
      dto.payerType === ManualChargePayerType.GUEST &&
      existing.clientId === null &&
      existing.payerName === dto.payerName?.trim() &&
      existing.payerPhoneNormalized ===
        this.requireExplicitFinancialPhone(dto.payerPhone?.trim() ?? '');
    const matches =
      existing.description === description &&
      existing.amount.equals(new Prisma.Decimal(dto.amount)) &&
      formatBusinessDate(existing.dueDate) === formatBusinessDate(dueDate) &&
      existing.financialCategoryId === dto.categoryId &&
      (registeredClientMatches || guestMatches);

    if (!matches) {
      throw new ConflictException(
        'A chave de idempotencia ja pertence a outra cobranca avulsa. Inicie uma nova cobranca.',
      );
    }
  }

  private async waitForPixReservation(id: string) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const intent = await this.prisma.paymentIntent.findUnique({ where: { id } });
      if (!intent || intent.status !== 'CREATED') return intent;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    return null;
  }

  private async acquireClientPhoneLock(tx: Prisma.TransactionClient, clientId: string) {
    const executable = tx as Prisma.TransactionClient & {
      $executeRawUnsafe?: (query: string, ...values: unknown[]) => Promise<unknown>;
    };

    await executable.$executeRawUnsafe?.(
      'SELECT id FROM clients WHERE id = $1::uuid FOR UPDATE',
      clientId,
    );
  }

  private async ensureNoActivePixForReceivables(
    tx: Prisma.TransactionClient,
    receivableIds: string[],
  ) {
    const activeIntent = await this.findActivePixForReceivables(tx, receivableIds);

    if (activeIntent) {
      throw new ConflictException(
        this.presentActivePixConflict(activeIntent, [...new Set(receivableIds)]),
      );
    }
  }

  private findActivePixForReceivables(
    tx: Pick<Prisma.TransactionClient, 'paymentIntent'>,
    receivableIds: string[],
  ) {
    return tx.paymentIntent.findFirst({
      where: {
        status: { in: [...activePixStatuses] },
        OR: [
          { receivableId: { in: receivableIds } },
          { paymentGroup: { items: { some: { receivableId: { in: receivableIds } } } } },
        ],
      },
      include: {
        receivable: {
          include: {
            clientReference: true,
          },
        },
        paymentGroup: {
          include: {
            items: {
              include: {
                receivable: {
                  include: {
                    clientReference: true,
                  },
                },
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    });
  }

  private findActiveIndividualPixForReceivables(
    tx: Pick<Prisma.TransactionClient, 'paymentIntent'>,
    receivableIds: string[],
  ) {
    return tx.paymentIntent.findFirst({
      where: {
        status: { in: [...activePixStatuses] },
        receivableId: { in: receivableIds },
      },
    });
  }

  private presentActivePixConflict(
    intent: ActivePixConflictIntent,
    selectedReceivableIds: string[],
  ) {
    const paymentIntent = this.presentPaymentIntent(intent);

    if (intent.receivable) {
      return {
        message: 'Ja existe um PIX ativo para uma das contas selecionadas.',
        code: 'ACTIVE_PIX_CONFLICT',
        activePix: {
          type: 'INDIVIDUAL',
          matchesSelectedGroup: false,
          paymentIntent,
          receivable: this.presentActivePixReceivable(intent.receivable),
        },
      };
    }

    const groupItems = intent.paymentGroup?.items ?? [];
    const selected = [...selectedReceivableIds].sort();
    const groupedReceivableIds = groupItems.map((item) => item.receivableId).sort();
    const matchesSelectedGroup =
      selected.length === groupedReceivableIds.length &&
      selected.every((id, index) => id === groupedReceivableIds[index]);

    return {
      message: 'Ja existe um PIX ativo para uma das contas selecionadas.',
      code: 'ACTIVE_PIX_CONFLICT',
      activePix: {
        type: 'GROUPED',
        matchesSelectedGroup,
        paymentIntent,
        paymentGroup: intent.paymentGroup
          ? {
              id: intent.paymentGroup.id,
              itemCount: groupItems.length,
              totalAmount: intent.amount.toFixed(2),
              items: groupItems.map((item) => this.presentActivePixReceivable(item.receivable)),
            }
          : null,
      },
    };
  }

  private presentActivePixReceivable(
    receivable: Prisma.ReceivableGetPayload<{ include: { clientReference: true } }>,
  ) {
    return {
      id: receivable.id,
      description: receivable.description,
      amount: receivable.amount.toFixed(2),
      dueDate: formatBusinessDate(receivable.dueDate),
      status: receivable.status,
      clientReferenceId: receivable.clientReferenceId,
      reference:
        receivable.clientReference?.reference ??
        (receivable.purpose === 'MANUAL_CHARGE' ? 'Cobranca avulsa' : ''),
    };
  }

  private sumReceivables(receivables: Pick<GroupReceivable, 'amount'>[]) {
    return receivables.reduce(
      (total, receivable) => total.add(receivable.amount),
      new Prisma.Decimal('0.00'),
    );
  }

  private buildPaymentGroupDescription(receivables: GroupReceivable[]) {
    const references = receivables
      .map((receivable) => receivable.clientReference?.reference)
      .filter(Boolean)
      .join(', ');

    return `Pagamento agrupado: ${receivables.length} contas${references ? ` (${references})` : ''}`;
  }

  private presentReceivable(receivable: ReceivableWithRelations) {
    return {
      sourceKind: 'RECEIVABLE',
      id: receivable.id,
      clientId: receivable.clientId,
      clientReferenceId: receivable.clientReferenceId,
      renewalId: receivable.renewalId,
      purpose: receivable.purpose,
      description: receivable.description,
      amount: receivable.amount.toFixed(2),
      dueDate: formatBusinessDate(receivable.dueDate),
      status: receivable.status,
      displayStatus: getReceivableDisplayStatus(receivable.status, receivable.dueDate),
      paidAt: receivable.paidAt ? formatBusinessDate(receivable.paidAt) : null,
      canceledAt: receivable.canceledAt?.toISOString() ?? null,
      cancelReason: receivable.cancelReason,
      paymentTransactionId: receivable.paymentTransaction?.id ?? null,
      paymentIntents: receivable.paymentIntents.map((intent) => this.presentPaymentIntent(intent)),
      createdAt: receivable.createdAt,
      updatedAt: receivable.updatedAt,
      payerName: receivable.payerName,
      payerPhone: receivable.payerPhone,
      payerPhoneMasked: this.maskPhone(receivable.payerPhoneNormalized),
      payerPhoneNormalized: receivable.payerPhoneNormalized,
      financialCategoryId: receivable.financialCategoryId,
      category: receivable.financialCategory
        ? {
            id: receivable.financialCategory.id,
            name: receivable.financialCategory.name,
            type: receivable.financialCategory.type,
          }
        : null,
      manualChargeIdempotencyKey: receivable.manualChargeIdempotencyKey,
      activePix:
        receivable.paymentIntents
          .filter((intent) => activePixStatuses.includes(intent.status))
          .map((intent) => this.presentPaymentIntent(intent))[0] ?? null,
      client: receivable.client
        ? {
            email: receivable.client.email,
            id: receivable.client.id,
            name: receivable.client.name,
            preferredPixProvider: receivable.client.preferredPixProvider,
            reference: receivable.clientReference?.reference ?? receivable.client.reference,
          }
        : null,
      clientReference: receivable.clientReference
        ? {
            id: receivable.clientReference.id,
            reference: receivable.clientReference.reference,
            planName: receivable.clientReference.plan.name,
            status: receivable.clientReference.status,
          }
        : null,
      renewal: receivable.renewal
        ? {
            id: receivable.renewal.id,
            planName: receivable.renewal.planName,
          }
        : null,
    };
  }

  private presentLegacyImportReceivable(transaction: TransactionWithRelations) {
    const clientReference = transaction.clientReference ?? transaction.receivable?.clientReference;

    return {
      sourceKind: 'LEGACY_IMPORT',
      id: `legacy:${transaction.id}`,
      sourceId: transaction.id,
      clientId: transaction.clientId,
      clientReferenceId:
        transaction.clientReferenceId ?? transaction.receivable?.clientReferenceId ?? null,
      renewalId: null,
      purpose: 'RENEWAL',
      description: 'Pagamento / Receita histórica',
      amount: transaction.amount.toFixed(2),
      dueDate: formatBusinessDate(transaction.transactionDate),
      status: 'PAGO',
      displayStatus: 'PAGO',
      paidAt: formatBusinessDate(transaction.transactionDate),
      canceledAt: null,
      cancelReason: null,
      paymentTransactionId: transaction.id,
      paymentIntents: [],
      paymentMethod: transaction.paymentMethod,
      origin: transaction.origin,
      category: transaction.category,
      originalDescription: transaction.description,
      notes: transaction.notes,
      createdAt: transaction.createdAt,
      updatedAt: transaction.updatedAt,
      client: transaction.client
        ? {
            id: transaction.client.id,
            name: transaction.client.name,
            reference: clientReference?.reference ?? transaction.client.reference,
          }
        : null,
      clientReference: clientReference
        ? {
            id: clientReference.id,
            reference: clientReference.reference,
            status: clientReference.status,
          }
        : null,
      renewal: null,
    };
  }

  private async resolvePixCreationAccess(
    provider?: PaymentProviderCode,
  ): Promise<PixProviderCredentialAccess> {
    const credentials = this.paymentCredentials as PaymentProviderCredentialsService & {
      resolvePixCreationAccess?: (
        requestedProvider?: PaymentProviderCode,
      ) => Promise<PixProviderCredentialAccess>;
    };
    if (credentials.resolvePixCreationAccess) {
      return credentials.resolvePixCreationAccess(provider);
    }

    return {
      provider: provider ?? 'MOCK',
      token: null,
      credentialId: null,
      environment: null,
      credentialFingerprint: null,
      accountIdHash: null,
      proofExpiresAt: null,
    };
  }

  private async createPixRemoteEvent(
    tx: Prisma.TransactionClient,
    args: { data: Prisma.PaymentIntentRemoteEventUncheckedCreateInput },
  ) {
    const delegate = (
      tx as Prisma.TransactionClient & {
        paymentIntentRemoteEvent?: {
          create: (input: typeof args) => Promise<unknown>;
        };
      }
    ).paymentIntentRemoteEvent;
    if (!delegate) {
      if (process.env.NODE_ENV === 'test') return;
      throw new Error('PIX_REMOTE_AUDIT_UNAVAILABLE');
    }
    await delegate.create(args);
  }

  private async recordPixLateResult(
    id: string,
    provider: PaymentProviderCode,
    error: PixLateResultError,
  ) {
    await this.prisma.paymentIntentRemoteEvent.create({
      data: {
        paymentIntentId: id,
        type: 'LATE_RESULT_IGNORED',
        provider,
        metadata: { providerTransactionId: error.providerTransactionId },
      },
    });
  }

  private async markPixRemoteDispatching(id: string, provider: PaymentProviderCode) {
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.paymentIntent.updateMany({
        where: { id, provider, status: 'CREATED', remoteState: 'RESERVED' },
        data: { remoteState: 'DISPATCHING', remoteAttemptedAt: new Date() },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Reserva PIX mudou antes da chamada externa.');
      }
      await this.createPixRemoteEvent(tx, {
        data: { paymentIntentId: id, type: 'DISPATCHING', provider },
      });
    });
  }

  private async markPixRemoteUncertain(id: string, provider: PaymentProviderCode, error: unknown) {
    const errorCode = error instanceof Error ? error.name.slice(0, 100) : 'UNKNOWN_ERROR';
    const errorMessage =
      error instanceof Error ? error.message.slice(0, 500) : 'Falha externa sem detalhe seguro.';
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.paymentIntent.updateMany({
        where: { id, provider, status: 'CREATED', remoteState: 'DISPATCHING' },
        data: {
          remoteState: 'UNCERTAIN',
          remoteUncertainAt: new Date(),
          remoteLastErrorCode: errorCode,
          remoteLastErrorMessage: errorMessage,
        },
      });
      if (updated.count === 1) {
        await this.createPixRemoteEvent(tx, {
          data: {
            paymentIntentId: id,
            type: 'UNCERTAIN',
            provider,
            metadata: { errorCode },
          },
        });
        await this.createPixAutomaticRecoveryJob(tx, id, provider);
      }
    });
  }

  private async createPixAutomaticRecoveryJob(
    tx: Prisma.TransactionClient,
    paymentIntentId: string,
    provider: PaymentProviderCode,
  ) {
    const delegate = (
      tx as Prisma.TransactionClient & {
        pixAutomaticRecoveryJob?: {
          upsert: (input: unknown) => Promise<unknown>;
        };
      }
    ).pixAutomaticRecoveryJob;
    if (!delegate) {
      if (process.env.NODE_ENV === 'test') return;
      throw new Error('PIX_AUTOMATIC_RECOVERY_AUDIT_UNAVAILABLE');
    }
    await delegate.upsert({
      where: { paymentIntentId },
      create: { paymentIntentId, provider },
      update: {},
    });
  }

  private pixRemoteIdentityMetadata(access: PixProviderCredentialAccess) {
    return {
      provider: access.provider,
      environment: access.environment,
      credentialId: access.credentialId,
      credentialFingerprint: access.credentialFingerprint,
      accountIdHash: access.accountIdHash,
    };
  }

  private presentPaymentIntent(
    intent: Prisma.PaymentIntentGetPayload<object> & {
      automaticRecoveryJob?: Prisma.PixAutomaticRecoveryJobGetPayload<object> | null;
    },
  ) {
    const automaticRecovery = intent.automaticRecoveryJob
      ? {
          status: intent.automaticRecoveryJob.status,
          attemptCount: intent.automaticRecoveryJob.attemptCount,
          maxAttempts: intent.automaticRecoveryJob.maxAttempts,
          lastErrorCode: intent.automaticRecoveryJob.lastErrorCode,
          nextAttemptAt: intent.automaticRecoveryJob.nextAttemptAt.toISOString(),
        }
      : null;

    return {
      id: intent.id,
      receivableId: intent.receivableId,
      paymentGroupId: intent.paymentGroupId ?? null,
      provider: intent.provider,
      providerTransactionId: intent.providerTransactionId,
      externalStatus: intent.externalStatus,
      externalDepixId: intent.externalDepixId,
      blockchainTxId: intent.blockchainTxId,
      status: intent.status,
      amount: intent.amount.toFixed(2),
      pixCopyPaste: intent.pixCopyPaste,
      qrCodeData: intent.qrCodeData,
      expiresAt: intent.expiresAt?.toISOString() ?? null,
      paidAt: intent.paidAt?.toISOString() ?? null,
      lastSyncAt: intent.lastSyncAt?.toISOString() ?? null,
      failureCode: intent.failureCode,
      failureMessage: intent.failureMessage,
      automaticRecovery,
      createdAt: intent.createdAt.toISOString(),
      updatedAt: intent.updatedAt.toISOString(),
    };
  }

  private isPaymentIntentPixExpired(intent: Prisma.PaymentIntentGetPayload<object>) {
    if (
      intent.status === 'EXPIRED' ||
      intent.status === 'SUPERSEDED' ||
      intent.status === 'CANCELED'
    ) {
      return true;
    }

    return Boolean(intent.expiresAt && intent.expiresAt.getTime() <= Date.now());
  }

  private hasCrmPaymentIntentScope(intent: Prisma.PaymentIntentGetPayload<object>) {
    return Boolean(intent.receivableId || intent.paymentGroupId);
  }

  private presentTransaction(transaction: TransactionWithRelations) {
    return {
      id: transaction.id,
      type: transaction.type,
      origin: transaction.origin,
      paymentMethod: transaction.paymentMethod,
      categoryId: transaction.categoryId,
      clientId: transaction.clientId,
      clientReferenceId:
        transaction.clientReferenceId ?? transaction.receivable?.clientReferenceId ?? null,
      receivableId: transaction.receivableId,
      paymentGroupId: transaction.paymentGroupId ?? null,
      description: transaction.description,
      amount: transaction.amount.toFixed(2),
      transactionDate: formatBusinessDate(transaction.transactionDate),
      notes: transaction.notes,
      createdByUserId: transaction.createdByUserId,
      createdAt: transaction.createdAt,
      updatedAt: transaction.updatedAt,
      category: transaction.category,
      client: transaction.client
        ? {
            id: transaction.client.id,
            name: transaction.client.name,
            reference:
              transaction.clientReference?.reference ??
              transaction.receivable?.clientReference?.reference ??
              transaction.client.reference,
          }
        : null,
      clientReference:
        (transaction.clientReference ?? transaction.receivable?.clientReference)
          ? {
              id: (transaction.clientReference ?? transaction.receivable?.clientReference)!.id,
              reference: (transaction.clientReference ?? transaction.receivable?.clientReference)!
                .reference,
            }
          : null,
    };
  }

  private presentPagination(page: number, pageSize: number, total: number) {
    return {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  private formatDecimal(value: Prisma.Decimal | null) {
    return (value ?? new Prisma.Decimal(0)).toFixed(2);
  }

  private decimalToNumber(value: Prisma.Decimal | null) {
    return Number(this.formatDecimal(value));
  }

  private formatCurrency(value: Prisma.Decimal | number) {
    return `R$ ${Number(value).toFixed(2)}`;
  }

  private getPaymentNotificationUrl() {
    const explicit = this.config.get<string>('FASTDEPIX_NOTIFICATION_URL')?.trim();

    if (explicit) {
      return explicit;
    }

    return null;
  }

  private assertMercadoPagoGroupPhase(provider: PaymentProviderCode | undefined) {
    if (provider === 'MERCADO_PAGO') {
      throw new BadRequestException(
        'Pix agrupado Mercado Pago sera habilitado somente na fase MERCADOPAGO-PIX-GROUP1.',
      );
    }
  }

  private optionalTrim(value: string | undefined) {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  }

  private normalizeCategoryName(name: string) {
    const normalized = name.trim();

    if (!normalized) {
      throw new BadRequestException('Informe o nome da categoria.');
    }

    return normalized;
  }

  private async ensureCategoryNameAvailable(
    name: string,
    type: FinancialTransactionType,
    ignoreId?: string,
  ) {
    const existing = await this.prisma.financialCategory.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        type,
        ...(ignoreId ? { NOT: { id: ignoreId } } : {}),
      },
    });

    if (existing) {
      throw new ConflictException('Ja existe uma categoria com este nome.');
    }
  }

  private handleCategoryError(error: unknown): never {
    if (this.isUniqueConstraint(error)) {
      throw new ConflictException('Ja existe uma categoria com este nome.');
    }

    throw error;
  }

  private isUniqueConstraint(error: unknown) {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
  }
}
