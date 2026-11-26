import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import {
  isWhatsAppRecoveryDispatchBlocking,
  WhatsAppRecoveryEligibilityService,
} from './whatsapp-recovery-eligibility.service';

function predecessor(
  id: string,
  phone: string,
  overrides: Record<string, unknown> = {},
) {
  const clientId = `client-${id}`;
  return {
    id,
    whatsAppConnectionId: 'original-connection',
    clientId,
    phoneNormalized: phone,
    phoneE164: `+${phone}`,
    client: {
      id: clientId,
      phoneNormalized: phone,
      phoneE164: `+${phone}`,
    },
    successorLink: null,
    predecessorLink: null,
    predecessorPreparation: null,
    ...overrides,
  };
}

function message(
  conversationId: string,
  connectionId = 'original-connection',
) {
  return {
    conversationId,
    whatsAppConnectionId: connectionId,
    providerMessageId: `provider-${conversationId}`,
    rawMetadata: { providerJids: { lids: [`${conversationId}@lid`] } },
  };
}

function createHarness(input: {
  predecessors: ReturnType<typeof predecessor>[];
  messages?: ReturnType<typeof message>[];
  attendances?: Array<{
    conversationId: string;
    whatsAppConnectionId: string;
    status: string;
  }>;
  duplicates?: Array<{
    id: string;
    clientId: string | null;
    phoneNormalized: string;
  }>;
  dispatches?: Array<Record<string, unknown>>;
  targetConnectionExists?: boolean;
}) {
  const dispatches = input.dispatches ?? [];
  const dispatchEvidence = input.predecessors.map((item) => ({
    predecessorConversationId: item.id,
    hasActiveOrRetryableDispatch: dispatches.some((dispatch) => {
      const clientMatches =
        Boolean(item.clientId) && dispatch.clientId === item.clientId;
      const phoneMatches =
        (typeof dispatch.phone === 'string' ? dispatch.phone : '').replace(
          /[^0-9]/g,
          '',
        ) ===
        item.phoneNormalized;
      return (
        (clientMatches || phoneMatches) &&
        isWhatsAppRecoveryDispatchBlocking(dispatch as never)
      );
    }),
  }));
  const conversationFindMany = vi
    .fn()
    .mockResolvedValueOnce(input.predecessors)
    .mockResolvedValueOnce(
      input.duplicates ??
        input.predecessors.map((item) => ({
          id: item.id,
          clientId: item.clientId,
          phoneNormalized: item.phoneNormalized,
        })),
    );
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue(dispatchEvidence),
    whatsAppConnection: {
      findUnique: vi
        .fn()
        .mockResolvedValue(
          input.targetConnectionExists === false
            ? null
            : { id: 'target-connection' },
        ),
    },
    whatsAppConversation: { findMany: conversationFindMany },
    whatsAppMessage: {
      findMany: vi
        .fn()
        .mockResolvedValueOnce(
          (input.messages ?? []).map((item) => ({
            conversationId: item.conversationId,
            whatsAppConnectionId: item.whatsAppConnectionId,
          })),
        )
        .mockResolvedValueOnce(input.messages ?? []),
    },
    whatsAppAttendance: {
      findMany: vi.fn().mockResolvedValue(input.attendances ?? []),
    },
    messageDispatch: {
      findMany: vi.fn().mockResolvedValue(dispatches),
    },
  };
  const prisma = {
    $transaction: vi.fn(
      async (
        callback: (transaction: typeof tx) => Promise<unknown>,
        options: unknown,
      ) => {
        void options;
        return callback(tx);
      },
    ),
  };

  return {
    prisma,
    tx,
    service: new WhatsAppRecoveryEligibilityService(prisma as never),
  };
}

describe('WhatsAppRecoveryEligibilityService', () => {
  it('uses a repeatable-read transaction forced to read-only', async () => {
    const candidate = predecessor('candidate', '5544999990001');
    const harness = createHarness({
      predecessors: [candidate],
      messages: [message(candidate.id)],
    });

    await expect(
      harness.service.evaluate({
        predecessorConversationIds: [candidate.id],
        targetConnectionId: 'target-connection',
      }),
    ).resolves.toMatchObject({
      items: [
        {
          predecessorConversationId: candidate.id,
          classification: {
            category: 'REMOTE_IDENTITY_PROOF_REQUIRED',
            shortlistIncluded: true,
          },
        },
      ],
      shortlist: [{ predecessorConversationId: candidate.id }],
    });

    expect(harness.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    expect(harness.tx.$executeRaw).toHaveBeenCalledOnce();
    expect(harness.tx.$executeRaw.mock.calls[0]?.[0]).toMatchObject({
      sql: 'SET TRANSACTION READ ONLY',
      values: [],
    });
    expect(harness.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(harness.tx.messageDispatch.findMany).not.toHaveBeenCalled();
  });

  it('applies bounded diagnostic statement and transaction timeouts when requested', async () => {
    const candidate = predecessor('candidate-timeout', '5544999990012');
    const harness = createHarness({
      predecessors: [candidate],
      messages: [message(candidate.id)],
    });
    harness.tx.$queryRaw.mockResolvedValueOnce([{ set_config: '250ms' }]);

    await harness.service.evaluate(
      {
        predecessorConversationIds: [candidate.id],
        targetConnectionId: 'target-connection',
      },
      { statementTimeoutMs: 250, transactionTimeoutMs: 500 },
    );

    expect(harness.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 500,
      },
    );
    expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(2);
    const statementTimeoutQuery = harness.tx.$queryRaw.mock.calls[0]?.[0] as
      | Prisma.Sql
      | undefined;
    expect(statementTimeoutQuery?.sql).toContain('statement_timeout');
    expect(statementTimeoutQuery?.values).toEqual(['250ms']);
  });

  it('derives the shortlist and preserves terminal and Billing dispatch blockers', async () => {
    const potential = predecessor('potential', '5544999990002');
    const billingBlocked = predecessor('billing', '5544999990003');
    const terminal = predecessor('terminal', '5544999990004', {
      predecessorPreparation: { status: 'CANCELLED' },
    });
    const harness = createHarness({
      predecessors: [potential, billingBlocked, terminal],
      messages: [
        message(potential.id),
        message(billingBlocked.id),
        message(terminal.id),
      ],
      dispatches: [
        {
          whatsAppConnectionId: 'target-connection',
          clientId: billingBlocked.clientId,
          phone: billingBlocked.phoneNormalized,
          origin: 'BILLING',
          status: 'SCHEDULED',
          attempts: 0,
          providerMessageId: null,
          errorCode: null,
          sentAt: null,
        },
      ],
    });

    const result = await harness.service.evaluate({
      predecessorConversationIds: [
        potential.id,
        billingBlocked.id,
        terminal.id,
      ],
      targetConnectionId: 'target-connection',
    });

    expect(
      result.items.map((item) => [item.predecessorConversationId, item.classification.category]),
    ).toEqual([
      [potential.id, 'REMOTE_IDENTITY_PROOF_REQUIRED'],
      [billingBlocked.id, 'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED'],
      [terminal.id, 'TERMINAL_PREPARATION_RETRY_BLOCKED'],
    ]);
    expect(result.shortlist.map((item) => item.predecessorConversationId)).toEqual([
      potential.id,
    ]);
  });

  it('maps history, attendance, duplicate and missing provider evidence fail-closed', async () => {
    const history = predecessor('history', '5544999990005');
    const attendance = predecessor('attendance', '5544999990006');
    const duplicate = predecessor('duplicate', '5544999990007');
    const noAnchor = predecessor('no-anchor', '5544999990008');
    const harness = createHarness({
      predecessors: [history, attendance, duplicate, noAnchor],
      messages: [
        message(history.id, 'wrong-connection'),
        message(attendance.id),
        message(duplicate.id),
      ],
      attendances: [
        {
          conversationId: attendance.id,
          whatsAppConnectionId: attendance.whatsAppConnectionId,
          status: 'IN_PROGRESS',
        },
      ],
      duplicates: [
        ...[history, attendance, duplicate, noAnchor].map((item) => ({
          id: item.id,
          clientId: item.clientId,
          phoneNormalized: item.phoneNormalized,
        })),
        {
          id: 'duplicate-on-current-connection',
          clientId: duplicate.clientId,
          phoneNormalized: duplicate.phoneNormalized,
        },
      ],
    });

    const result = await harness.service.evaluate({
      predecessorConversationIds: [
        history.id,
        attendance.id,
        duplicate.id,
        noAnchor.id,
      ],
      targetConnectionId: 'target-connection',
    });

    expect(result.items.map((item) => item.classification.category)).toEqual([
      'HISTORY_CONNECTION_MISMATCH_MANUAL_REVIEW',
      'ACTIVE_ATTENDANCE_BLOCKED',
      'DUPLICATE_IDENTITY_MANUAL_REVIEW',
      'LOCAL_PROVIDER_EVIDENCE_MISSING_MANUAL_REVIEW',
    ]);
    expect(result.shortlist).toEqual([]);
  });

  it('preserves a healthy linked continuity ahead of duplicate evidence', async () => {
    const candidate = predecessor('healthy-predecessor', '5544999990009', {
      successorLink: {
        successorConversationId: 'healthy-successor',
        successor: {
          id: 'healthy-successor',
          whatsAppConnectionId: 'target-connection',
          clientId: 'client-healthy-predecessor',
          phoneNormalized: '5544999990009',
          phoneE164: '+5544999990009',
        },
      },
    });
    const harness = createHarness({
      predecessors: [candidate],
      messages: [
        message(candidate.id),
        message('healthy-successor', 'target-connection'),
      ],
      duplicates: [
        {
          id: candidate.id,
          clientId: candidate.clientId,
          phoneNormalized: candidate.phoneNormalized,
        },
        {
          id: 'healthy-successor',
          clientId: candidate.clientId,
          phoneNormalized: candidate.phoneNormalized,
        },
      ],
    });

    const result = await harness.service.evaluate({
      predecessorConversationIds: [candidate.id],
      targetConnectionId: 'target-connection',
    });

    expect(result.items[0]?.classification.category).toBe(
      'ALREADY_RECOVERED_HEALTHY',
    );
    expect(result.shortlist).toEqual([]);
  });

  it('rejects invalid batches and missing database references', async () => {
    const candidate = predecessor('candidate', '5544999990010');
    const harness = createHarness({ predecessors: [candidate] });

    await expect(
      harness.service.evaluate({
        predecessorConversationIds: [],
        targetConnectionId: 'target-connection',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      harness.service.evaluate({
        predecessorConversationIds: [candidate.id, candidate.id],
        targetConnectionId: 'target-connection',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();

    const missingTarget = createHarness({
      predecessors: [candidate],
      targetConnectionExists: false,
    });
    await expect(
      missingTarget.service.evaluate({
        predecessorConversationIds: [candidate.id],
        targetConnectionId: 'target-connection',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const missingPredecessor = createHarness({ predecessors: [] });
    await expect(
      missingPredecessor.service.evaluate({
        predecessorConversationIds: [candidate.id],
        targetConnectionId: 'target-connection',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('fails the whole batch when dispatch evidence is ambiguous', async () => {
    const candidate = predecessor('candidate', '5544999990011');
    const harness = createHarness({
      predecessors: [candidate],
      messages: [message(candidate.id)],
    });
    harness.tx.$queryRaw.mockResolvedValueOnce([
      {
        predecessorConversationId: candidate.id,
        hasActiveOrRetryableDispatch: false,
      },
      {
        predecessorConversationId: candidate.id,
        hasActiveOrRetryableDispatch: true,
      },
    ]);

    await expect(
      harness.service.evaluate({
        predecessorConversationIds: [candidate.id],
        targetConnectionId: 'target-connection',
      }),
    ).rejects.toThrow('ambiguous result');
  });
});

describe('isWhatsAppRecoveryDispatchBlocking', () => {
  const base = {
    origin: 'BILLING',
    status: 'FAILED',
    attempts: 1,
    providerMessageId: null,
    errorCode: 'PROVIDER_TEMPORARY_ERROR',
    sentAt: null,
  };

  it.each(['PENDING', 'SCHEDULED', 'PROCESSING'])(
    'blocks active status %s without a Billing exception',
    (status) => {
      expect(isWhatsAppRecoveryDispatchBlocking({ ...base, status })).toBe(true);
    },
  );

  it('blocks retryable FAILED for both Billing and Recovery', () => {
    expect(isWhatsAppRecoveryDispatchBlocking(base)).toBe(true);
    expect(
      isWhatsAppRecoveryDispatchBlocking({ ...base, origin: 'RECOVERY' }),
    ).toBe(true);
  });

  it.each([
    { attempts: 3 },
    { providerMessageId: 'provider-confirmed' },
    { sentAt: new Date('2026-11-19T00:00:00.000Z') },
    { errorCode: 'PROVIDER_CONFIRMATION_MISSING' },
    { errorCode: 'PROVIDER_PERSISTENCE_UNCERTAIN' },
    { errorCode: 'PROVIDER_RESULT_UNCERTAIN' },
  ])('does not retry terminal or uncertain FAILED evidence: %j', (override) => {
    expect(isWhatsAppRecoveryDispatchBlocking({ ...base, ...override })).toBe(
      false,
    );
  });

  it('does not block terminal dispatch statuses', () => {
    expect(isWhatsAppRecoveryDispatchBlocking({ ...base, status: 'SENT' })).toBe(
      false,
    );
    expect(
      isWhatsAppRecoveryDispatchBlocking({ ...base, status: 'CANCELED' }),
    ).toBe(false);
    expect(
      isWhatsAppRecoveryDispatchBlocking({ ...base, status: 'IGNORED' }),
    ).toBe(false);
  });
});
