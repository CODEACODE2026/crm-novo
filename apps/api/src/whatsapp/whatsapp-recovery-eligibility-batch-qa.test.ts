import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import {
  isWhatsAppRecoveryDispatchBlocking,
  WhatsAppRecoveryEligibilityService,
} from './whatsapp-recovery-eligibility.service';

function batchHarness(size: 1 | 5 | 10 | 25) {
  const predecessors = Array.from({ length: size }, (_, index) => {
    const suffix = String(index).padStart(2, '0');
    const phone = `55449999800${suffix}`;
    return {
      id: `predecessor-${suffix}`,
      whatsAppConnectionId: 'original-connection',
      clientId: `client-${suffix}`,
      phoneNormalized: phone,
      phoneE164: `+${phone}`,
      client: {
        id: `client-${suffix}`,
        phoneNormalized: phone,
        phoneE164: `+${phone}`,
      },
      successorLink: null,
      predecessorLink: null,
      predecessorPreparation: null,
    };
  });
  const historyMessages = predecessors.map((item) => ({
    conversationId: item.id,
    whatsAppConnectionId: item.whatsAppConnectionId,
  }));
  const providerEvidence = predecessors.map((item) => ({
    conversationId: item.id,
    providerMessageId: `provider-${item.id}`,
    rawMetadata: { providerJids: { lids: [`${item.id}@lid`] } },
  }));
  const attendances: Array<{
    conversationId: string;
    whatsAppConnectionId: string;
    status: string;
  }> = [];
  const duplicates = predecessors.map((item) => ({
    id: item.id,
    clientId: item.clientId,
    phoneNormalized: item.phoneNormalized,
  }));
  const dispatches: Array<Record<string, unknown>> = [];

  if (size >= 5) {
    const historyCase = predecessors[1]!;
    historyMessages[1] = {
      conversationId: historyCase.id,
      whatsAppConnectionId: 'unrelated-connection',
    };
    const attendanceCase = predecessors[2]!;
    attendances.push({
      conversationId: attendanceCase.id,
      whatsAppConnectionId: attendanceCase.whatsAppConnectionId,
      status: 'PENDING',
    });
    const duplicateCase = predecessors[3]!;
    duplicates.push({
      id: 'isolated-duplicate',
      clientId: duplicateCase.clientId,
      phoneNormalized: duplicateCase.phoneNormalized,
    });
    const dispatchCase = predecessors[4]!;
    dispatches.push({
      whatsAppConnectionId: 'target-connection',
      clientId: dispatchCase.clientId,
      phone: dispatchCase.phoneNormalized,
      origin: 'BILLING',
      status: 'SCHEDULED',
      attempts: 0,
      providerMessageId: null,
      errorCode: null,
      sentAt: null,
    });
  }

  const conversationFindMany = vi
    .fn()
    .mockResolvedValueOnce(predecessors)
    .mockResolvedValueOnce(duplicates);
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue(
      predecessors.map((item) => ({
        predecessorConversationId: item.id,
        hasActiveOrRetryableDispatch: dispatches.some(
          (dispatch) =>
            (dispatch.clientId === item.clientId ||
              (typeof dispatch.phone === 'string' ? dispatch.phone : '').replace(
                /[^0-9]/g,
                '',
              ) ===
                item.phoneNormalized) &&
            isWhatsAppRecoveryDispatchBlocking(dispatch as never),
        ),
      })),
    ),
    whatsAppConnection: {
      findUnique: vi.fn().mockResolvedValue({ id: 'target-connection' }),
    },
    whatsAppConversation: { findMany: conversationFindMany },
    whatsAppMessage: {
      findMany: vi
        .fn()
        .mockResolvedValueOnce(historyMessages)
        .mockResolvedValueOnce(providerEvidence),
    },
    whatsAppAttendance: {
      findMany: vi.fn().mockResolvedValue(attendances),
    },
    messageDispatch: {
      findMany: vi.fn().mockResolvedValue(dispatches),
    },
  };
  const prisma = {
    $transaction: vi.fn(
      async (callback: (transaction: typeof tx) => Promise<unknown>) =>
        callback(tx),
    ),
  };

  return {
    predecessors,
    tx,
    service: new WhatsAppRecoveryEligibilityService(prisma as never),
  };
}

describe('WhatsApp recovery eligibility batch isolation QA', () => {
  it.each([1, 5, 10, 25] as const)(
    'keeps classifications isolated and shortlist parity closed for batch %i',
    async (size) => {
      const harness = batchHarness(size);
      const result = await harness.service.evaluate({
        predecessorConversationIds: harness.predecessors.map((item) => item.id),
        targetConnectionId: 'target-connection',
      });

      const expectedCategories = Array.from(
        { length: size },
        () => 'REMOTE_IDENTITY_PROOF_REQUIRED',
      );
      if (size >= 5) {
        expectedCategories.splice(
          1,
          4,
          'HISTORY_CONNECTION_MISMATCH_MANUAL_REVIEW',
          'ACTIVE_ATTENDANCE_BLOCKED',
          'DUPLICATE_IDENTITY_MANUAL_REVIEW',
          'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED',
        );
      }

      expect(result.items.map((item) => item.classification.category)).toEqual(
        expectedCategories,
      );
      expect(result.shortlist).toEqual(
        result.items.filter(
          (item) =>
            item.classification.category === 'REMOTE_IDENTITY_PROOF_REQUIRED',
        ),
      );
      expect(result.shortlist).toHaveLength(size >= 5 ? size - 4 : size);

      expect(harness.tx.whatsAppConnection.findUnique).toHaveBeenCalledTimes(1);
      expect(harness.tx.whatsAppConversation.findMany).toHaveBeenCalledTimes(2);
      expect(harness.tx.whatsAppMessage.findMany).toHaveBeenCalledTimes(2);
      expect(harness.tx.whatsAppAttendance.findMany).toHaveBeenCalledTimes(1);
      expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(harness.tx.messageDispatch.findMany).not.toHaveBeenCalled();
      expect(harness.tx.$executeRaw).toHaveBeenCalledWith(
        expect.objectContaining({
          sql: 'SET TRANSACTION READ ONLY',
          values: [],
        }) as Prisma.Sql,
      );
    },
  );

  it('fails closed when an evidence read fails and returns no partial batch', async () => {
    const harness = batchHarness(5);
    harness.tx.whatsAppAttendance.findMany.mockRejectedValueOnce(
      new Error('isolated read failure'),
    );

    await expect(
      harness.service.evaluate({
        predecessorConversationIds: harness.predecessors.map((item) => item.id),
        targetConnectionId: 'target-connection',
      }),
    ).rejects.toThrow('isolated read failure');
  });
});
