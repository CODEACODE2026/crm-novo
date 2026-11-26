import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WhatsAppRecoveryDiagnosticCoordinationService } from './whatsapp-recovery-diagnostic-coordination.service';
import { WhatsAppRecoveryDiagnosticController } from './whatsapp-recovery-diagnostic.controller';
import { WhatsAppRecoveryDiagnosticService } from './whatsapp-recovery-diagnostic.service';
import { WhatsAppRecoveryEligibilityService } from './whatsapp-recovery-eligibility.service';

const runDatabaseTests =
  process.env.RUN_DATABASE_DIAGNOSTIC_TESTS === '1';

describe.skipIf(!runDatabaseTests)(
  'WhatsApp recovery diagnostic on isolated PostgreSQL',
  () => {
    const prisma = new PrismaClient();
    const eligibility = new WhatsAppRecoveryEligibilityService(prisma as never);
    const configValues: Record<string, string> = {
      WHATSAPP_RECOVERY_DIAGNOSTIC_ENABLED: 'true',
      WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY:
        'task8a-isolated-postgres-reference-key-32-minimum',
      WHATSAPP_RECOVERY_DIAGNOSTIC_STATEMENT_TIMEOUT_MS: '5000',
      WHATSAPP_RECOVERY_DIAGNOSTIC_TRANSACTION_TIMEOUT_MS: '8000',
    };
    const config = { get: (key: string) => configValues[key] } as never;
    const coordination = new WhatsAppRecoveryDiagnosticCoordinationService(
      prisma as never,
      config,
    );
    const diagnostic = new WhatsAppRecoveryDiagnosticService(
      config,
      eligibility,
      coordination,
    );
    const controller = new WhatsAppRecoveryDiagnosticController(diagnostic);
    const created = {
      plans: new Set<string>(),
      clients: new Set<string>(),
      connections: new Set<string>(),
      conversations: new Set<string>(),
      messages: new Set<string>(),
      dispatches: new Set<string>(),
    };

    beforeAll(async () => prisma.$connect());

    afterEach(async () => {
      await prisma.$executeRaw(
        Prisma.sql`DELETE FROM "whatsapp_recovery_diagnostic_throttles"`,
      );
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

    it('is concurrent, sanitized and leaves all relevant row counts unchanged', async () => {
      const original = await createConnection('original', false);
      const current = await createConnection('current', true);
      const potential = await createCase(original.id, '554499992001');
      const blocked = await createCase(original.id, '554499992002');
      await createAnchor(potential.conversationId, original.id);
      await createAnchor(blocked.conversationId, original.id);
      const dispatch = await prisma.messageDispatch.create({
        data: {
          clientId: blocked.clientId,
          whatsAppConnectionId: current.id,
          phone: blocked.phone,
          body: 'task8a isolated dispatch',
          origin: 'BILLING',
          status: 'SCHEDULED',
          requestId: `task8a-dispatch-${randomUUID()}`,
        },
      });
      created.dispatches.add(dispatch.id);

      const predecessorConversationIds = [
        potential.conversationId,
        blocked.conversationId,
      ];
      const input = {
        targetConnectionId: current.id,
        predecessorConversationIds,
        comparisonMode: 'CANONICAL_ONLY' as const,
      };
      const before = await relevantCounts();
      const [first, second] = await Promise.all([
        controller.evaluate(
          { user: { id: randomUUID() } } as never,
          input,
        ),
        controller.evaluate(
          { user: { id: randomUUID() } } as never,
          input,
        ),
      ]);

      expect(first.items.map((item) => item.category)).toEqual([
        'REMOTE_IDENTITY_PROOF_REQUIRED',
        'ACTIVE_OR_RETRYABLE_DISPATCH_BLOCKED',
      ]);
      expect(first.summary).toMatchObject({ total: 2, shortlistCount: 1 });
      expect(first.items.map((item) => item.caseRef)).toEqual(
        second.items.map((item) => item.caseRef),
      );
      expect(first.runRef).not.toBe(second.runRef);
      const serialized = JSON.stringify([first, second]);
      for (const rawIdentifier of [
        original.id,
        current.id,
        potential.conversationId,
        blocked.conversationId,
        potential.clientId,
        blocked.clientId,
        potential.phone,
        blocked.phone,
      ]) {
        expect(serialized).not.toContain(rawIdentifier);
      }
      await expect(relevantCounts()).resolves.toEqual(before);
    });

    it('proves PostgreSQL cancels a statement under the local transaction timeout', async () => {
      await expect(
        prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
            await tx.$queryRaw(
              Prisma.sql`SELECT set_config('statement_timeout', '10ms', true)`,
            );
            await tx.$queryRaw(Prisma.sql`SELECT pg_sleep(0.1)`);
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
        ),
      ).rejects.toThrow(/canceling statement|statement timeout/i);
    });

    async function createConnection(label: string, active: boolean) {
      const connection = await prisma.whatsAppConnection.create({
        data: {
          name: `Task8A ${label} ${randomUUID()}`,
          providerUserId: `task8a-user-${randomUUID()}`,
          providerInstanceName: `task8a-instance-${randomUUID()}`,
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
          name: `Task8A plan ${randomUUID()}`,
          durationMonths: 1,
          defaultValue: '10.00',
        },
      });
      created.plans.add(plan.id);
      const client = await prisma.client.create({
        data: {
          name: `Task8A client ${randomUUID()}`,
          phone,
          phoneNormalized: phone,
          phoneE164: `+${phone}`,
          reference: `TASK8A-${randomUUID()}`,
          planId: plan.id,
          recurringValue: '10.00',
          dueDate: new Date('2026-12-01T00:00:00.000Z'),
          billingAnchorDay: 1,
          billingNoticeDays: 3,
        },
      });
      created.clients.add(client.id);
      const conversation = await prisma.whatsAppConversation.create({
        data: {
          whatsAppConnectionId: connectionId,
          clientId: client.id,
          phone,
          phoneNormalized: phone,
          phoneE164: `+${phone}`,
          contactName: 'Task8A isolated contact',
        },
      });
      created.conversations.add(conversation.id);
      return {
        clientId: client.id,
        conversationId: conversation.id,
        phone,
      };
    }

    async function createAnchor(conversationId: string, connectionId: string) {
      const message = await prisma.whatsAppMessage.create({
        data: {
          conversationId,
          whatsAppConnectionId: connectionId,
          providerMessageId: `task8a-provider-${randomUUID()}`,
          direction: 'INBOUND',
          type: 'TEXT',
          status: 'DELIVERED',
          text: 'task8a isolated fixture',
          rawMetadata: {
            providerJids: { lids: [`task8a-${randomUUID()}@lid`] },
          },
        },
      });
      created.messages.add(message.id);
    }

    async function relevantCounts() {
      const [conversations, messages, dispatches] = await Promise.all([
        prisma.whatsAppConversation.count({
          where: { id: { in: [...created.conversations] } },
        }),
        prisma.whatsAppMessage.count({
          where: { id: { in: [...created.messages] } },
        }),
        prisma.messageDispatch.count({
          where: { id: { in: [...created.dispatches] } },
        }),
      ]);
      return { conversations, messages, dispatches };
    }
  },
);
