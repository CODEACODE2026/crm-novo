import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildWhatsAppRecoveryDispatchEvidenceSql } from './whatsapp-recovery-dispatch-evidence.query';
import { WhatsAppRecoveryEligibilityService } from './whatsapp-recovery-eligibility.service';

const runPerformanceTests = process.env.RUN_DATABASE_PERFORMANCE_TESTS === '1';
const BATCH_SIZES = [1, 5, 10, 25] as const;
const MESSAGES_PER_CASE = 250;
const UNRELATED_DISPATCHES = 5_000;

interface ExplainNode {
  'Node Type': string;
  'Index Name'?: string;
  'Actual Rows'?: number;
  Plans?: ExplainNode[];
}

interface ExplainDocument {
  Plan: ExplainNode;
  'Planning Time': number;
  'Execution Time': number;
}

describe.skipIf(!runPerformanceTests)(
  'WhatsApp recovery eligibility performance on disposable PostgreSQL',
  () => {
    const queryEvents: string[] = [];
    let recordQueries = false;
    const prisma = new PrismaClient({
      log: [{ emit: 'event', level: 'query' }],
    });
    const service = new WhatsAppRecoveryEligibilityService(prisma as never);
    const predecessorIds: string[] = [];
    const clientIds: string[] = [];
    let originalConnectionId = '';
    let targetConnectionId = '';

    prisma.$on('query', (event) => {
      if (recordQueries) queryEvents.push(event.query);
    });

    beforeAll(async () => {
      await prisma.$connect();
      const databases = await prisma.$queryRaw<
        Array<{ databaseName: string }>
      >(Prisma.sql`SELECT current_database() AS "databaseName"`);
      const databaseName = databases[0]?.databaseName;
      if (!databaseName) {
        throw new Error('Could not resolve the disposable database name.');
      }
      if (!databaseName.startsWith('crm_task3_isolated_')) {
        throw new Error(
          `Performance QA requires a disposable crm_task3_isolated_* database, got ${databaseName}.`,
        );
      }
      await seedSyntheticFixture();
    }, 120_000);

    afterAll(async () => prisma.$disconnect());

    it(
      'keeps query count constant and reports latency for batches 1, 5, 10 and 25',
      async () => {
        const metrics: Array<{
          batchSize: number;
          p50Ms: number;
          p95Ms: number;
          sqlStatements: number;
          shortlistSize: number;
        }> = [];

        for (const batchSize of BATCH_SIZES) {
          const ids = predecessorIds.slice(0, batchSize);
          await service.evaluate({
            predecessorConversationIds: ids,
            targetConnectionId,
          });

          const samples: number[] = [];
          let result: Awaited<ReturnType<typeof service.evaluate>> | undefined;
          let sqlStatements = 0;
          for (let sample = 0; sample < 5; sample += 1) {
            queryEvents.length = 0;
            recordQueries = true;
            const startedAt = performance.now();
            result = await service.evaluate({
              predecessorConversationIds: ids,
              targetConnectionId,
            });
            samples.push(performance.now() - startedAt);
            recordQueries = false;
            if (sample === 0) sqlStatements = queryEvents.length;
            expect(queryEvents).toHaveLength(sqlStatements);
          }

          expect(result?.items).toHaveLength(batchSize);
          expect(result?.shortlist).toHaveLength(batchSize);
          expect(
            result?.items.every(
              (item) =>
                item.classification.category ===
                'REMOTE_IDENTITY_PROOF_REQUIRED',
            ),
          ).toBe(true);
          metrics.push({
            batchSize,
            p50Ms: percentile(samples, 0.5),
            p95Ms: percentile(samples, 0.95),
            sqlStatements,
            shortlistSize: result?.shortlist.length ?? 0,
          });
        }

        expect(new Set(metrics.map((metric) => metric.sqlStatements)).size).toBe(1);
        expect(metrics.every((metric) => metric.p95Ms < 10_000)).toBe(true);
        console.info('TASK3_PERFORMANCE_METRICS', JSON.stringify(metrics));
      },
      120_000,
    );

    it('reports the critical query plans with ANALYZE and BUFFERS', async () => {
      const ids = predecessorIds.slice(0, 25);
      const conversationIdSql = uuidList(ids);
      const clientIdSql = uuidList(clientIds);
      const connectionIdSql = uuidList([
        originalConnectionId,
        targetConnectionId,
      ]);
      const planReports = {
        historyMessages: await explain(Prisma.sql`
          SELECT "conversationId", "whatsAppConnectionId"
          FROM "whatsapp_messages"
          WHERE "conversationId" IN (${conversationIdSql})
        `),
        providerEvidence: await explain(Prisma.sql`
          SELECT "conversationId", "providerMessageId", "rawMetadata"
          FROM "whatsapp_messages"
          WHERE "conversationId" IN (${conversationIdSql})
            AND "providerMessageId" IS NOT NULL
        `),
        attendances: await explain(Prisma.sql`
          SELECT "conversationId", "whatsAppConnectionId", "status"
          FROM "whatsapp_attendances"
          WHERE "conversationId" IN (${conversationIdSql})
        `),
        duplicateIdentity: await explain(Prisma.sql`
          SELECT "id", "clientId", "phoneNormalized"
          FROM "whatsapp_conversations"
          WHERE "phoneNormalized" IN (${Prisma.join(
            ids.map((_, index) => `5544998${String(index).padStart(6, '0')}`),
          )})
             OR "clientId" IN (${clientIdSql})
        `),
        dispatchCandidates: await explain(Prisma.sql`
          SELECT "whatsAppConnectionId", "clientId", "phone", "origin", "status",
                 "attempts", "providerMessageId", "errorCode", "sentAt"
          FROM "message_dispatches"
          WHERE "whatsAppConnectionId" IN (${connectionIdSql})
            AND "status" IN (
              CAST('PENDING' AS "MessageDispatchStatus"),
              CAST('SCHEDULED' AS "MessageDispatchStatus"),
              CAST('PROCESSING' AS "MessageDispatchStatus"),
              CAST('FAILED' AS "MessageDispatchStatus")
            )
        `),
        dispatchEvidenceUnion: await explain(
          buildWhatsAppRecoveryDispatchEvidenceSql(
            {
              cases: ids.map((id, index) => ({
                predecessorConversationId: id,
                clientId: clientIds[index]!,
                phoneNormalized: `5544998${String(index).padStart(6, '0')}`,
              })),
              relevantConnectionIds: [originalConnectionId, targetConnectionId],
            },
            'UNION',
          ),
        ),
      };

      expect(planReports.historyMessages.actualRows).toBe(25 * MESSAGES_PER_CASE);
      expect(planReports.providerEvidence.actualRows).toBe(25);
      expect(planReports.attendances.actualRows).toBe(0);
      expect(planReports.dispatchCandidates.actualRows).toBe(UNRELATED_DISPATCHES);
      expect(planReports.dispatchEvidenceUnion.actualRows).toBe(25);
      expect(planReports.historyMessages.nodeTypes.length).toBeGreaterThan(0);
      expect(planReports.attendances.nodeTypes.length).toBeGreaterThan(0);
      console.info('TASK3_EXPLAIN_REPORT', JSON.stringify(planReports));
    }, 120_000);

    it('proves repeatable-read snapshot stability and read-only write rejection', async () => {
      const writer = new PrismaClient();
      await writer.$connect();
      const probePhone = '5544998999999';
      try {
        await prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
            const before = await tx.messageDispatch.count({
              where: { phone: probePhone },
            });
            await writer.messageDispatch.create({
              data: {
                whatsAppConnectionId: originalConnectionId,
                phone: probePhone,
                body: 'synthetic task3 concurrency probe',
                origin: 'RECOVERY',
                status: 'SCHEDULED',
                requestId: `task3-concurrency-${randomUUID()}`,
              },
            });
            const during = await tx.messageDispatch.count({
              where: { phone: probePhone },
            });
            expect(during).toBe(before);
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
        );
        await expect(
          prisma.$transaction(
            async (tx) => {
              await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
              await tx.messageDispatch.create({
                data: {
                  whatsAppConnectionId: originalConnectionId,
                  phone: probePhone,
                  body: 'must be rejected',
                  origin: 'RECOVERY',
                  requestId: `task3-readonly-${randomUUID()}`,
                },
              });
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
          ),
        ).rejects.toThrow();
      } finally {
        await writer.messageDispatch.deleteMany({ where: { phone: probePhone } });
        await writer.$disconnect();
      }
    });

    async function explain(query: Prisma.Sql) {
      const rows = await prisma.$queryRaw<Array<{ 'QUERY PLAN': unknown }>>(
        Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`,
      );
      const rawPlan = rows[0]?.['QUERY PLAN'];
      const document = (rawPlan as ExplainDocument[] | undefined)?.[0];
      if (!document) {
        throw new Error('PostgreSQL did not return an EXPLAIN document.');
      }
      const nodes: ExplainNode[] = [];
      const visit = (node: ExplainNode) => {
        nodes.push(node);
        node.Plans?.forEach(visit);
      };
      visit(document.Plan);
      return {
        executionMs: document['Execution Time'],
        planningMs: document['Planning Time'],
        actualRows: document.Plan['Actual Rows'] ?? 0,
        nodeTypes: [...new Set(nodes.map((node) => node['Node Type']))],
        indexNames: [
          ...new Set(
            nodes
              .map((node) => node['Index Name'])
              .filter((name): name is string => Boolean(name)),
          ),
        ],
      };
    }

    function percentile(samples: number[], quantile: number) {
      const ordered = [...samples].sort((left, right) => left - right);
      const index = Math.min(
        ordered.length - 1,
        Math.ceil(ordered.length * quantile) - 1,
      );
      return Number(ordered[index]!.toFixed(3));
    }

    function uuidList(values: string[]) {
      return Prisma.join(
        values.map((value) => Prisma.sql`CAST(${value} AS UUID)`),
      );
    }

    async function seedSyntheticFixture() {
      const original = await prisma.whatsAppConnection.create({
        data: connectionData('original', false),
      });
      const target = await prisma.whatsAppConnection.create({
        data: connectionData('target', true),
      });
      originalConnectionId = original.id;
      targetConnectionId = target.id;

      for (let index = 0; index < 25; index += 1) {
        const phone = `5544998${String(index).padStart(6, '0')}`;
        const plan = await prisma.plan.create({
          data: {
            name: `Task3 plan ${index} ${randomUUID()}`,
            durationMonths: 1,
            defaultValue: '10.00',
          },
        });
        const client = await prisma.client.create({
          data: {
            name: `Task3 synthetic client ${index}`,
            phone,
            phoneNormalized: phone,
            phoneE164: `+${phone}`,
            reference: `TASK3-${randomUUID()}`,
            planId: plan.id,
            recurringValue: '10.00',
            dueDate: new Date('2026-12-01T00:00:00.000Z'),
            billingAnchorDay: 1,
            billingNoticeDays: 3,
          },
        });
        clientIds.push(client.id);
        const conversation = await prisma.whatsAppConversation.create({
          data: {
            whatsAppConnectionId: original.id,
            clientId: client.id,
            phone,
            phoneNormalized: phone,
            phoneE164: `+${phone}`,
            contactName: 'Task3 synthetic contact',
          },
        });
        predecessorIds.push(conversation.id);
        await prisma.whatsAppMessage.createMany({
          data: Array.from({ length: MESSAGES_PER_CASE }, (_, messageIndex) => ({
            conversationId: conversation.id,
            whatsAppConnectionId: original.id,
            providerMessageId:
              messageIndex === 0 ? `task3-provider-${randomUUID()}` : null,
            direction: messageIndex % 2 === 0 ? 'INBOUND' : 'OUTBOUND',
            type: 'TEXT',
            text: 'synthetic performance message',
            status: 'SENT',
            rawMetadata:
              messageIndex === 0
                ? { providerJids: { lids: [`task3-lid-${index}@lid`] } }
                : Prisma.JsonNull,
          })),
        });
      }

      for (let offset = 0; offset < UNRELATED_DISPATCHES; offset += 500) {
        await prisma.messageDispatch.createMany({
          data: Array.from({ length: 500 }, (_, chunkIndex) => {
            const index = offset + chunkIndex;
            return {
              whatsAppConnectionId:
                index % 2 === 0 ? original.id : target.id,
              phone: `55119${String(index).padStart(7, '0')}`,
              body: 'synthetic performance dispatch',
              origin: index % 3 === 0 ? 'BILLING' : 'RECOVERY',
              status: index % 4 === 0 ? 'FAILED' : 'SCHEDULED',
              attempts: index % 4 === 0 ? 1 : 0,
              errorCode:
                index % 4 === 0 ? 'PROVIDER_TEMPORARY_ERROR' : null,
              requestId: `task3-dispatch-${randomUUID()}`,
            };
          }),
        });
      }
    }

    function connectionData(label: string, active: boolean) {
      return {
        name: `Task3 ${label} ${randomUUID()}`,
        providerUserId: `task3-user-${randomUUID()}`,
        providerInstanceName: `task3-instance-${randomUUID()}`,
        providerTokenEncrypted: 'isolated-encrypted-token',
        phone: '5544998000000',
        status: active ? ('CONNECTED' as const) : ('ERROR' as const),
        connected: active,
        loggedIn: active,
        webhookConfigured: active,
      };
    }
  },
);
