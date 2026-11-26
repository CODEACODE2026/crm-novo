import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WhatsAppRecoveryEligibilityService } from './whatsapp-recovery-eligibility.service';

const runDatabaseTests = process.env.RUN_DATABASE_TESTS === '1';

describe.skipIf(!runDatabaseTests)(
  'WhatsApp recovery eligibility on isolated PostgreSQL',
  () => {
    const prisma = new PrismaClient();
    const service = new WhatsAppRecoveryEligibilityService(prisma as never);
    const created = {
      plans: new Set<string>(),
      clients: new Set<string>(),
      connections: new Set<string>(),
      conversations: new Set<string>(),
      messages: new Set<string>(),
      attendances: new Set<string>(),
      dispatches: new Set<string>(),
      continuities: new Set<string>(),
      preparations: new Set<string>(),
    };

    beforeAll(async () => prisma.$connect());

    afterEach(async () => {
      await prisma.whatsAppConversationSuccessorPreparation.deleteMany({
        where: { id: { in: [...created.preparations] } },
      });
      await prisma.whatsAppConversationContinuity.deleteMany({
        where: { id: { in: [...created.continuities] } },
      });
      await prisma.whatsAppAttendance.deleteMany({
        where: { id: { in: [...created.attendances] } },
      });
      await prisma.messageDispatch.deleteMany({
        where: { id: { in: [...created.dispatches] } },
      });
      await prisma.whatsAppMessage.deleteMany({
        where: { id: { in: [...created.messages] } },
      });
      await prisma.whatsAppConversation.deleteMany({
        where: { id: { in: [...created.conversations] } },
      });
      await prisma.whatsAppConnection.deleteMany({
        where: { id: { in: [...created.connections] } },
      });
      await prisma.client.deleteMany({
        where: { id: { in: [...created.clients] } },
      });
      await prisma.plan.deleteMany({
        where: { id: { in: [...created.plans] } },
      });
      Object.values(created).forEach((ids) => ids.clear());
    });

    afterAll(async () => prisma.$disconnect());

    it('classifies the canonical local gates in one read-only snapshot', async () => {
      const original = await createConnection('original', false);
      const current = await createConnection('current', true);

      const potential = await createCase(original.id, '554499991001');
      await createAnchorMessage(potential.conversation.id, original.id);

      const billing = await createCase(original.id, '554499991002');
      await createAnchorMessage(billing.conversation.id, original.id);
      await createDispatch({
        clientId: billing.client.id,
        connectionId: current.id,
        phone: billing.client.phoneNormalized,
        origin: 'BILLING',
        status: 'SCHEDULED',
      });

      const recovery = await createCase(original.id, '554499991003');
      await createAnchorMessage(recovery.conversation.id, original.id);
      await createDispatch({
        clientId: recovery.client.id,
        connectionId: original.id,
        phone: recovery.client.phoneNormalized,
        origin: 'RECOVERY',
        status: 'FAILED',
        attempts: 1,
        errorCode: 'PROVIDER_TEMPORARY_ERROR',
      });

      const terminal = await createCase(original.id, '554499991004');
      await createAnchorMessage(terminal.conversation.id, original.id);
      const preparation =
        await prisma.whatsAppConversationSuccessorPreparation.create({
          data: {
            predecessorConversationId: terminal.conversation.id,
            successorConversationSnapshotId: randomUUID(),
            targetConnectionId: current.id,
            batchKey: `task2-terminal-${randomUUID()}`,
            idempotencyKey: `task2-terminal-${randomUUID()}`,
            status: 'CANCELLED',
            cancelledAt: new Date('2026-11-19T00:00:00.000Z'),
          },
        });
      created.preparations.add(preparation.id);

      const noAnchor = await createCase(original.id, '554499991005');

      const duplicate = await createCase(original.id, '554499991006');
      await createAnchorMessage(duplicate.conversation.id, original.id);
      await createConversation(
        current.id,
        duplicate.client.id,
        duplicate.client.phoneNormalized,
      );

      const activeAttendance = await createCase(original.id, '554499991007');
      const attendanceOpeningMessage = await createAnchorMessage(
        activeAttendance.conversation.id,
        original.id,
      );
      const attendance = await prisma.whatsAppAttendance.create({
        data: {
          conversationId: activeAttendance.conversation.id,
          whatsAppConnectionId: original.id,
          clientId: activeAttendance.client.id,
          status: 'IN_PROGRESS',
          openedAt: new Date('2026-11-19T01:00:00.000Z'),
          openedByMessageId: attendanceOpeningMessage.id,
        },
      });
      created.attendances.add(attendance.id);

      const historyMismatch = await createCase(original.id, '554499991008');
      await createAnchorMessage(historyMismatch.conversation.id, current.id);

      const healthy = await createCase(original.id, '554499991009');
      await createAnchorMessage(healthy.conversation.id, original.id);
      const healthySuccessor = await createConversation(
        current.id,
        healthy.client.id,
        healthy.client.phoneNormalized,
      );
      await createAnchorMessage(healthySuccessor.id, current.id);
      const continuity = await prisma.whatsAppConversationContinuity.create({
        data: {
          predecessorConversationId: healthy.conversation.id,
          successorConversationId: healthySuccessor.id,
        },
      });
      created.continuities.add(continuity.id);

      const predecessorConversationIds = [
        potential.conversation.id,
        billing.conversation.id,
        recovery.conversation.id,
        terminal.conversation.id,
        noAnchor.conversation.id,
        duplicate.conversation.id,
        activeAttendance.conversation.id,
        historyMismatch.conversation.id,
        healthy.conversation.id,
      ];
      const countsBefore = await relevantCounts();

      const result = await service.evaluate({
        predecessorConversationIds,
        targetConnectionId: current.id,
      });

      expect(
        result.items.map((item) => [
          item.predecessorConversationId,
          item.classification.category,
        ]),
      ).toEqual([
        [potential.conversation.id, 'REMOTE_IDENTITY_PROOF_REQUIRED'],
        [billing.conversation.id, 'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED'],
        [recovery.conversation.id, 'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED'],
        [terminal.conversation.id, 'TERMINAL_PREPARATION_RETRY_BLOCKED'],
        [
          noAnchor.conversation.id,
          'LOCAL_PROVIDER_EVIDENCE_MISSING_MANUAL_REVIEW',
        ],
        [duplicate.conversation.id, 'DUPLICATE_IDENTITY_MANUAL_REVIEW'],
        [activeAttendance.conversation.id, 'ACTIVE_ATTENDANCE_BLOCKED'],
        [
          historyMismatch.conversation.id,
          'HISTORY_CONNECTION_MISMATCH_MANUAL_REVIEW',
        ],
        [healthy.conversation.id, 'ALREADY_RECOVERED_HEALTHY'],
      ]);
      expect(result.shortlist.map((item) => item.predecessorConversationId)).toEqual([
        potential.conversation.id,
      ]);
      await expect(relevantCounts()).resolves.toEqual(countsBefore);
    });

    async function createConnection(label: string, active: boolean) {
      const connection = await prisma.whatsAppConnection.create({
        data: {
          name: `Task2 ${label} ${randomUUID()}`,
          providerUserId: `task2-user-${randomUUID()}`,
          providerInstanceName: `task2-instance-${randomUUID()}`,
          providerTokenEncrypted: 'isolated-encrypted-token',
          phone: '5544999900000',
          status: active ? 'CONNECTED' : 'ERROR',
          connected: active,
          loggedIn: active,
          webhookConfigured: active,
        },
      });
      created.connections.add(connection.id);
      return connection;
    }

    async function createCase(connectionId: string, phone: string) {
      const plan = await prisma.plan.create({
        data: {
          name: `Task2 plan ${randomUUID()}`,
          durationMonths: 1,
          defaultValue: '10.00',
        },
      });
      created.plans.add(plan.id);
      const client = await prisma.client.create({
        data: {
          name: `Task2 client ${randomUUID()}`,
          phone,
          phoneNormalized: phone,
          phoneE164: `+${phone}`,
          reference: `TASK2-${randomUUID()}`,
          planId: plan.id,
          recurringValue: '10.00',
          dueDate: new Date('2026-12-01T00:00:00.000Z'),
          billingAnchorDay: 1,
          billingNoticeDays: 3,
        },
      });
      created.clients.add(client.id);
      const conversation = await createConversation(
        connectionId,
        client.id,
        client.phoneNormalized,
      );
      return { client, conversation };
    }

    async function createConversation(
      connectionId: string,
      clientId: string,
      phone: string,
    ) {
      const conversation = await prisma.whatsAppConversation.create({
        data: {
          whatsAppConnectionId: connectionId,
          clientId,
          phone,
          phoneNormalized: phone,
          phoneE164: `+${phone}`,
          contactName: 'Task2 isolated contact',
        },
      });
      created.conversations.add(conversation.id);
      return conversation;
    }

    async function createAnchorMessage(
      conversationId: string,
      connectionId: string,
    ) {
      const message = await prisma.whatsAppMessage.create({
        data: {
          conversationId,
          whatsAppConnectionId: connectionId,
          providerMessageId: `task2-provider-${randomUUID()}`,
          direction: 'INBOUND',
          type: 'TEXT',
          status: 'DELIVERED',
          text: 'isolated fixture',
          rawMetadata: {
            providerJids: { lids: [`task2-${randomUUID()}@lid`] },
          },
        },
      });
      created.messages.add(message.id);
      return message;
    }

    async function createDispatch(input: {
      clientId: string;
      connectionId: string;
      phone: string;
      origin: 'BILLING' | 'RECOVERY';
      status: 'SCHEDULED' | 'FAILED';
      attempts?: number;
      errorCode?: string;
    }) {
      const dispatch = await prisma.messageDispatch.create({
        data: {
          clientId: input.clientId,
          whatsAppConnectionId: input.connectionId,
          phone: input.phone,
          body: 'isolated dispatch fixture',
          origin: input.origin,
          status: input.status,
          requestId: `task2-dispatch-${randomUUID()}`,
          attempts: input.attempts ?? 0,
          errorCode: input.errorCode ?? null,
        },
      });
      created.dispatches.add(dispatch.id);
      return dispatch;
    }

    async function relevantCounts() {
      const [
        conversations,
        messages,
        attendances,
        dispatches,
        continuities,
        preparations,
      ] = await Promise.all([
        prisma.whatsAppConversation.count({
          where: { id: { in: [...created.conversations] } },
        }),
        prisma.whatsAppMessage.count({
          where: { id: { in: [...created.messages] } },
        }),
        prisma.whatsAppAttendance.count({
          where: { id: { in: [...created.attendances] } },
        }),
        prisma.messageDispatch.count({
          where: { id: { in: [...created.dispatches] } },
        }),
        prisma.whatsAppConversationContinuity.count({
          where: { id: { in: [...created.continuities] } },
        }),
        prisma.whatsAppConversationSuccessorPreparation.count({
          where: { id: { in: [...created.preparations] } },
        }),
      ]);
      return {
        conversations,
        messages,
        attendances,
        dispatches,
        continuities,
        preparations,
      };
    }
  },
);
