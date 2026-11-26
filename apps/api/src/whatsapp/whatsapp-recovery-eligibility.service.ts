import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import {
  classifyWhatsAppRecovery,
  deriveWhatsAppRecoveryShortlist,
  type WhatsAppRecoveryClassification,
  type WhatsAppRecoveryContractFacts,
  type WhatsAppRecoveryContinuityState,
  type WhatsAppRecoveryPreparationState,
} from './whatsapp-recovery-contract';
import { queryWhatsAppRecoveryDispatchEvidence } from './whatsapp-recovery-dispatch-evidence.query';

const MAX_BATCH_SIZE = 25;
const ACTIVE_DISPATCH_STATUSES = new Set(['PENDING', 'SCHEDULED', 'PROCESSING']);
const NON_RETRYABLE_UNCERTAIN_ERROR_CODES = new Set([
  'PROVIDER_CONFIRMATION_MISSING',
  'PROVIDER_PERSISTENCE_UNCERTAIN',
  'PROVIDER_RESULT_UNCERTAIN',
]);

const predecessorSelect = {
  id: true,
  whatsAppConnectionId: true,
  clientId: true,
  phoneNormalized: true,
  phoneE164: true,
  client: {
    select: {
      id: true,
      phoneNormalized: true,
      phoneE164: true,
    },
  },
  successorLink: {
    select: {
      successorConversationId: true,
      successor: {
        select: {
          id: true,
          whatsAppConnectionId: true,
          clientId: true,
          phoneNormalized: true,
          phoneE164: true,
        },
      },
    },
  },
  predecessorLink: {
    select: {
      predecessorConversationId: true,
    },
  },
  predecessorPreparation: {
    select: {
      status: true,
    },
  },
} satisfies Prisma.WhatsAppConversationSelect;

type Predecessor = Prisma.WhatsAppConversationGetPayload<{
  select: typeof predecessorSelect;
}>;

interface DispatchCandidate {
  whatsAppConnectionId: string | null;
  clientId: string | null;
  phone: string;
  origin: string;
  status: string;
  attempts: number;
  providerMessageId: string | null;
  errorCode: string | null;
  sentAt: Date | null;
}

interface ConversationHistoryEvidence {
  conversationId: string;
  whatsAppConnectionId: string;
}

interface LocalProviderEvidence {
  conversationId: string;
  providerMessageId: string | null;
  rawMetadata: Prisma.JsonValue | null;
}

interface ConversationAttendanceEvidence {
  conversationId: string;
  whatsAppConnectionId: string;
  status: string;
}

interface DuplicateConversationEvidence {
  id: string;
  clientId: string | null;
  phoneNormalized: string;
}

export interface WhatsAppRecoveryEligibilityInput {
  predecessorConversationIds: readonly string[];
  targetConnectionId: string;
}

export interface WhatsAppRecoveryEligibilityExecutionOptions {
  statementTimeoutMs?: number;
  transactionTimeoutMs?: number;
}

export interface WhatsAppRecoveryEligibilityItem {
  predecessorConversationId: string;
  classification: WhatsAppRecoveryClassification;
}

export interface WhatsAppRecoveryEligibilityResult {
  items: WhatsAppRecoveryEligibilityItem[];
  shortlist: WhatsAppRecoveryEligibilityItem[];
}

export function isWhatsAppRecoveryDispatchBlocking(
  dispatch: Pick<
    DispatchCandidate,
    | 'status'
    | 'attempts'
    | 'providerMessageId'
    | 'errorCode'
    | 'sentAt'
    | 'origin'
  >,
): boolean {
  if (ACTIVE_DISPATCH_STATUSES.has(dispatch.status)) return true;
  if (dispatch.status !== 'FAILED') return false;

  return (
    dispatch.attempts < 3 &&
    !dispatch.providerMessageId &&
    !dispatch.sentAt &&
    !NON_RETRYABLE_UNCERTAIN_ERROR_CODES.has(dispatch.errorCode?.trim() ?? '')
  );
}

@Injectable()
export class WhatsAppRecoveryEligibilityService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async evaluate(
    input: WhatsAppRecoveryEligibilityInput,
    options: WhatsAppRecoveryEligibilityExecutionOptions = {},
  ): Promise<WhatsAppRecoveryEligibilityResult> {
    const predecessorConversationIds = [...input.predecessorConversationIds];
    this.validateInput(predecessorConversationIds, input.targetConnectionId);

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
        if (options.statementTimeoutMs !== undefined) {
          await tx.$queryRaw(
            Prisma.sql`SELECT set_config(
              'statement_timeout',
              ${`${options.statementTimeoutMs}ms`},
              true
            )`,
          );
        }
        return this.evaluateInTransaction(tx, {
          predecessorConversationIds,
          targetConnectionId: input.targetConnectionId,
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        ...(options.transactionTimeoutMs !== undefined
          ? { timeout: options.transactionTimeoutMs }
          : {}),
      },
    );
  }

  evaluateInTransaction(
    tx: Prisma.TransactionClient,
    input: WhatsAppRecoveryEligibilityInput,
  ): Promise<WhatsAppRecoveryEligibilityResult> {
    const predecessorConversationIds = [...input.predecessorConversationIds];
    this.validateInput(predecessorConversationIds, input.targetConnectionId);
    return this.evaluateInReadOnlyTransaction(
      tx,
      predecessorConversationIds,
      input.targetConnectionId,
    );
  }

  private validateInput(
    predecessorConversationIds: string[],
    targetConnectionId: string,
  ) {
    if (!targetConnectionId.trim()) {
      throw new BadRequestException('Target connection is required.');
    }
    if (
      predecessorConversationIds.length === 0 ||
      predecessorConversationIds.length > MAX_BATCH_SIZE
    ) {
      throw new BadRequestException(
        `Recovery eligibility batch must contain between 1 and ${MAX_BATCH_SIZE} conversations.`,
      );
    }
    if (
      predecessorConversationIds.some((id) => !id.trim()) ||
      new Set(predecessorConversationIds).size !== predecessorConversationIds.length
    ) {
      throw new BadRequestException(
        'Recovery eligibility conversation IDs must be non-empty and unique.',
      );
    }
  }

  private async evaluateInReadOnlyTransaction(
    tx: Prisma.TransactionClient,
    predecessorConversationIds: string[],
    targetConnectionId: string,
  ): Promise<WhatsAppRecoveryEligibilityResult> {
    const [targetConnection, predecessors] = await Promise.all([
      tx.whatsAppConnection.findUnique({
        where: { id: targetConnectionId },
        select: { id: true },
      }),
      tx.whatsAppConversation.findMany({
        where: { id: { in: predecessorConversationIds } },
        select: predecessorSelect,
      }),
    ]);

    if (!targetConnection) {
      throw new BadRequestException('Target connection was not found.');
    }
    if (predecessors.length !== predecessorConversationIds.length) {
      throw new BadRequestException(
        'One or more predecessor conversations were not found.',
      );
    }

    const evidenceConversationIds = new Set(predecessorConversationIds);
    for (const predecessor of predecessors) {
      if (predecessor.successorLink?.successorConversationId) {
        evidenceConversationIds.add(
          predecessor.successorLink.successorConversationId,
        );
      }
    }

    const phoneNormalizedValues = [
      ...new Set(predecessors.map((predecessor) => predecessor.phoneNormalized)),
    ];
    const clientIds = [
      ...new Set(
        predecessors
          .map((predecessor) => predecessor.clientId)
          .filter((clientId): clientId is string => Boolean(clientId)),
      ),
    ];
    const relevantConnectionIds = [
      ...new Set([
        targetConnectionId,
        ...predecessors.map(
          (predecessor) => predecessor.whatsAppConnectionId,
        ),
      ]),
    ];

    const [
      historyMessages,
      localProviderEvidence,
      attendances,
      duplicateConversations,
      dispatchEvidence,
    ] =
      await Promise.all([
        tx.whatsAppMessage.findMany({
          where: { conversationId: { in: [...evidenceConversationIds] } },
          select: {
            conversationId: true,
            whatsAppConnectionId: true,
          },
        }),
        tx.whatsAppMessage.findMany({
          where: {
            conversationId: { in: predecessorConversationIds },
            providerMessageId: { not: null },
          },
          select: {
            conversationId: true,
            providerMessageId: true,
            rawMetadata: true,
          },
        }),
        tx.whatsAppAttendance.findMany({
          where: { conversationId: { in: [...evidenceConversationIds] } },
          select: {
            conversationId: true,
            whatsAppConnectionId: true,
            status: true,
          },
        }),
        tx.whatsAppConversation.findMany({
          where: {
            OR: [
              { phoneNormalized: { in: phoneNormalizedValues } },
              ...(clientIds.length > 0 ? [{ clientId: { in: clientIds } }] : []),
            ],
          },
          select: {
            id: true,
            clientId: true,
            phoneNormalized: true,
          },
        }),
        queryWhatsAppRecoveryDispatchEvidence(
          tx,
          {
            cases: predecessors.map((predecessor) => ({
              predecessorConversationId: predecessor.id,
              clientId: predecessor.clientId,
              phoneNormalized: predecessor.phoneNormalized,
            })),
            relevantConnectionIds,
          },
          'UNION',
        ),
      ]);

    const predecessorById = new Map(
      predecessors.map((predecessor) => [predecessor.id, predecessor]),
    );
    const dispatchEvidenceByPredecessorId = new Map(
      dispatchEvidence.map((evidence) => [
        evidence.predecessorConversationId,
        evidence.hasActiveOrRetryableDispatch,
      ]),
    );
    const items = predecessorConversationIds.map((predecessorConversationId) => {
      const predecessor = predecessorById.get(predecessorConversationId);
      if (!predecessor) {
        throw new BadRequestException(
          'One or more predecessor conversations were not found.',
        );
      }
      if (!dispatchEvidenceByPredecessorId.has(predecessorConversationId)) {
        throw new InternalServerErrorException(
          'Recovery dispatch evidence omitted a requested case.',
        );
      }
      const facts = this.buildFacts({
        predecessor,
        targetConnectionId,
        historyMessages,
        localProviderEvidence,
        attendances,
        duplicateConversations,
        hasActiveOrRetryableDispatch: dispatchEvidenceByPredecessorId.get(
          predecessorConversationId,
        )!,
      });
      return {
        predecessorConversationId,
        classification: classifyWhatsAppRecovery(facts),
      };
    });

    return {
      items,
      shortlist: deriveWhatsAppRecoveryShortlist(items),
    };
  }

  private buildFacts(input: {
    predecessor: Predecessor;
    targetConnectionId: string;
    historyMessages: ConversationHistoryEvidence[];
    localProviderEvidence: LocalProviderEvidence[];
    attendances: ConversationAttendanceEvidence[];
    duplicateConversations: DuplicateConversationEvidence[];
    hasActiveOrRetryableDispatch: boolean;
  }): WhatsAppRecoveryContractFacts {
    const successor = input.predecessor.successorLink?.successor ?? null;
    const relevantConversationConnections = new Map<string, string>([
      [input.predecessor.id, input.predecessor.whatsAppConnectionId],
    ]);
    if (successor) {
      relevantConversationConnections.set(
        successor.id,
        successor.whatsAppConnectionId,
      );
    }

    const hasHistoryConnectionMismatch =
      input.historyMessages.some(
        (message) => {
          const expectedConnectionId = relevantConversationConnections.get(
            message.conversationId,
          );
          return Boolean(
            expectedConnectionId &&
              expectedConnectionId !== message.whatsAppConnectionId,
          );
        },
      ) ||
      input.attendances.some(
        (attendance) => {
          const expectedConnectionId = relevantConversationConnections.get(
            attendance.conversationId,
          );
          return Boolean(
            expectedConnectionId &&
              expectedConnectionId !== attendance.whatsAppConnectionId,
          );
        },
      );

    const continuityState = this.resolveContinuityState({
      predecessor: input.predecessor,
      targetConnectionId: input.targetConnectionId,
      hasHistoryConnectionMismatch,
    });
    const predecessorProviderEvidence = input.localProviderEvidence.filter(
      (message) => message.conversationId === input.predecessor.id,
    );

    return {
      continuityState,
      preparationState: this.resolvePreparationState(input.predecessor),
      clientExists: Boolean(input.predecessor.client),
      predecessorPhoneE164: input.predecessor.phoneE164,
      clientPhoneE164: input.predecessor.client?.phoneE164 ?? null,
      predecessorPhoneNormalized: input.predecessor.phoneNormalized,
      clientPhoneNormalized:
        input.predecessor.client?.phoneNormalized ?? null,
      hasActiveAttendance: input.attendances.some(
        (attendance) =>
          relevantConversationConnections.has(attendance.conversationId) &&
          (attendance.status === 'PENDING' ||
            attendance.status === 'IN_PROGRESS'),
      ),
      hasHistoryConnectionMismatch,
      hasDuplicateIdentity:
        input.predecessor.whatsAppConnectionId === input.targetConnectionId ||
        input.duplicateConversations.some(
          (conversation) =>
            conversation.id !== input.predecessor.id &&
            (conversation.phoneNormalized ===
              input.predecessor.phoneNormalized ||
              (Boolean(input.predecessor.clientId) &&
                conversation.clientId === input.predecessor.clientId)),
        ),
      hasActiveOrRetryableDispatch: input.hasActiveOrRetryableDispatch,
      hasLocalProviderAnchor: predecessorProviderEvidence.some(
        (message) =>
          Boolean(message.providerMessageId) &&
          this.hasProviderLidEvidence(message.rawMetadata),
      ),
    };
  }

  private resolveContinuityState(input: {
    predecessor: Predecessor;
    targetConnectionId: string;
    hasHistoryConnectionMismatch: boolean;
  }): WhatsAppRecoveryContinuityState {
    if (input.predecessor.predecessorLink) return 'CONCURRENT';

    const successor = input.predecessor.successorLink?.successor;
    if (!successor) return 'NONE';

    const e164Matches =
      !input.predecessor.phoneE164 ||
      !successor.phoneE164 ||
      input.predecessor.phoneE164 === successor.phoneE164;
    const healthy =
      successor.whatsAppConnectionId === input.targetConnectionId &&
      Boolean(input.predecessor.clientId) &&
      successor.clientId === input.predecessor.clientId &&
      successor.phoneNormalized === input.predecessor.phoneNormalized &&
      e164Matches &&
      !input.hasHistoryConnectionMismatch;

    return healthy ? 'HEALTHY' : 'INCONSISTENT';
  }

  private resolvePreparationState(
    predecessor: Predecessor,
  ): WhatsAppRecoveryPreparationState {
    return predecessor.predecessorPreparation?.status ?? 'NONE';
  }

  private hasProviderLidEvidence(rawMetadata: Prisma.JsonValue | null) {
    if (!rawMetadata || Array.isArray(rawMetadata) || typeof rawMetadata !== 'object') {
      return false;
    }
    const providerJids = rawMetadata.providerJids;
    if (
      !providerJids ||
      Array.isArray(providerJids) ||
      typeof providerJids !== 'object'
    ) {
      return false;
    }
    return (
      Array.isArray(providerJids.lids) &&
      providerJids.lids.some(
        (lid) => typeof lid === 'string' && Boolean(lid.trim()),
      )
    );
  }
}
