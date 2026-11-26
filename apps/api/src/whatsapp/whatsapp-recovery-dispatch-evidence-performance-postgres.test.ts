import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildWhatsAppRecoveryDispatchEvidenceSql,
  queryWhatsAppRecoveryDispatchEvidence,
  WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES,
  type WhatsAppRecoveryDispatchEvidenceCase,
  type WhatsAppRecoveryDispatchQueryStrategy,
} from './whatsapp-recovery-dispatch-evidence.query';

const runPerformanceTests =
  process.env.RUN_DATABASE_DISPATCH_PERFORMANCE_TESTS === '1';
const BATCH_SIZES = [1, 5, 10, 25] as const;
const VOLUMES = [5_000, 50_000, 250_000] as const;
const ITERATIONS = 5;

interface Dataset {
  volume: (typeof VOLUMES)[number];
  connectionIds: [string, string];
  cases: WhatsAppRecoveryDispatchEvidenceCase[];
}

interface ExplainNode {
  'Node Type': string;
  'Index Name'?: string;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: ExplainNode[];
}

interface ExplainDocument {
  Plan: ExplainNode;
  'Planning Time': number;
  'Execution Time': number;
}

interface Sample {
  elapsedMs: number;
  statements: number;
  payloadBytes: number;
  heapDeltaBytes: number;
  rssDeltaBytes: number;
}

describe.skipIf(!runPerformanceTests)(
  'WhatsApp recovery dispatch evidence strategy benchmarks',
  () => {
    const prisma = new PrismaClient();
    const datasets: Dataset[] = [];

    beforeAll(async () => {
      await prisma.$connect();
      await assertDisposableDatabase();
      for (const volume of VOLUMES) {
        datasets.push(await seedDataset(volume));
      }
      await prisma.$executeRaw(Prisma.sql`ANALYZE "message_dispatches"`);
    }, 300_000);

    afterAll(async () => prisma.$disconnect());

    it(
      'compares CTE JOIN, correlated EXISTS and UNION at every batch and volume',
      async () => {
        const dispatchCountBefore = await prisma.messageDispatch.count();
        const reports: Array<Record<string, unknown>> = [];

        for (const dataset of datasets) {
          for (const batchSize of BATCH_SIZES) {
            const input = {
              cases: dataset.cases.slice(0, batchSize),
              relevantConnectionIds: dataset.connectionIds,
            };
            for (const strategy of WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES) {
              await queryWhatsAppRecoveryDispatchEvidence(
                prisma,
                input,
                strategy,
              );
              const samples: Sample[] = [];
              for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                samples.push(await measureStrategy(input, strategy));
              }
              expect(samples.every((sample) => sample.statements === 1)).toBe(
                true,
              );
              reports.push(
                summarizeSamples(
                  strategy,
                  dataset.volume,
                  batchSize,
                  samples,
                ),
              );
            }
          }
        }

        expect(await prisma.messageDispatch.count()).toBe(dispatchCountBefore);
        console.info('TASK5_STRATEGY_BENCHMARKS', JSON.stringify(reports));
      },
      900_000,
    );

    it(
      'compares EXPLAIN ANALYZE BUFFERS for the three strategies',
      async () => {
        const reports: Array<Record<string, unknown>> = [];
        for (const dataset of datasets) {
          const input = {
            cases: dataset.cases,
            relevantConnectionIds: dataset.connectionIds,
          };
          for (const strategy of WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES) {
            reports.push({
              strategy,
              volume: dataset.volume,
              ...(await explain(
                buildWhatsAppRecoveryDispatchEvidenceSql(input, strategy),
              )),
            });
          }
        }
        console.info('TASK5_STRATEGY_EXPLAINS', JSON.stringify(reports));
      },
      300_000,
    );

    it(
      'gates UNION capacity across zero, partial and full match selectivity',
      async () => {
        const reports: Array<Record<string, unknown>> = [];

        for (const dataset of datasets) {
          const input = {
            cases: dataset.cases,
            relevantConnectionIds: dataset.connectionIds,
          };
          reports.push(
            await measureSelectivityGate(dataset, input, 'ZERO_MATCH'),
          );

          await seedMatchingDispatches(dataset, dataset.cases.slice(0, 5));
          reports.push(
            await measureSelectivityGate(dataset, input, 'PARTIAL_MATCH'),
          );

          await seedMatchingDispatches(dataset, dataset.cases.slice(5));
          reports.push(
            await measureSelectivityGate(dataset, input, 'FULL_MATCH'),
          );
        }

        expect(
          reports.every(
            (report) =>
              report.statements === 1 &&
              typeof report.p95Ms === 'number' &&
              report.p95Ms <= 2_000 &&
              typeof report.maxPayloadBytes === 'number' &&
              report.maxPayloadBytes <= 4_096,
          ),
          JSON.stringify(reports),
        ).toBe(true);
        console.info('TASK8G_CAPACITY_PREFLIGHT', JSON.stringify(reports));
      },
      300_000,
    );

    async function measureStrategy(
      input: {
        cases: WhatsAppRecoveryDispatchEvidenceCase[];
        relevantConnectionIds: [string, string];
      },
      strategy: WhatsAppRecoveryDispatchQueryStrategy,
      expectedMatches = 0,
    ): Promise<Sample> {
      let statements = 0;
      const countedTx = {
        $queryRaw: <T>(query: Prisma.Sql) => {
          statements += 1;
          return prisma.$queryRaw<T>(query);
        },
      } as unknown as Prisma.TransactionClient;
      const memoryBefore = process.memoryUsage();
      const startedAt = performance.now();
      const result = await queryWhatsAppRecoveryDispatchEvidence(
        countedTx,
        input,
        strategy,
      );
      const elapsedMs = performance.now() - startedAt;
      await new Promise<void>((resolve) => setImmediate(resolve));
      const memoryAfter = process.memoryUsage();

      expect(result).toHaveLength(input.cases.length);
      expect(
        result.filter((item) => item.hasActiveOrRetryableDispatch),
      ).toHaveLength(expectedMatches);
      return {
        elapsedMs,
        statements,
        payloadBytes: Buffer.byteLength(JSON.stringify(result)),
        heapDeltaBytes: Math.max(
          0,
          memoryAfter.heapUsed - memoryBefore.heapUsed,
        ),
        rssDeltaBytes: Math.max(0, memoryAfter.rss - memoryBefore.rss),
      };
    }

    async function measureSelectivityGate(
      dataset: Dataset,
      input: {
        cases: WhatsAppRecoveryDispatchEvidenceCase[];
        relevantConnectionIds: [string, string];
      },
      profile: 'ZERO_MATCH' | 'PARTIAL_MATCH' | 'FULL_MATCH',
    ) {
      const samples: Sample[] = [];
      const expectedMatches =
        profile === 'ZERO_MATCH' ? 0 : profile === 'PARTIAL_MATCH' ? 5 : 25;
      for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
        samples.push(await measureStrategy(input, 'UNION', expectedMatches));
      }
      const result = await queryWhatsAppRecoveryDispatchEvidence(
        prisma,
        input,
        'UNION',
      );
      expect(
        result.filter((item) => item.hasActiveOrRetryableDispatch),
      ).toHaveLength(expectedMatches);
      return {
        ...summarizeSamples('UNION', dataset.volume, 25, samples),
        profile,
        matchedCases: expectedMatches,
        ...(await explain(buildWhatsAppRecoveryDispatchEvidenceSql(input, 'UNION'))),
      };
    }

    async function seedMatchingDispatches(
      dataset: Dataset,
      cases: WhatsAppRecoveryDispatchEvidenceCase[],
    ) {
      await prisma.messageDispatch.createMany({
        data: cases.map((recoveryCase, index) => ({
          whatsAppConnectionId:
            index % 2 === 0
              ? dataset.connectionIds[0]
              : dataset.connectionIds[1],
          phone: recoveryCase.phoneNormalized,
          body: 'synthetic task8g capacity preflight match',
          origin: index % 2 === 0 ? ('BILLING' as const) : ('RECOVERY' as const),
          status: 'SCHEDULED' as const,
          attempts: 0,
          requestId: `task8g-${dataset.volume}-${randomUUID()}`,
        })),
      });
      await prisma.$executeRaw(Prisma.sql`ANALYZE "message_dispatches"`);
    }

    function summarizeSamples(
      strategy: string,
      volume: number,
      batchSize: number,
      samples: Sample[],
    ) {
      const times = samples.map((sample) => sample.elapsedMs).sort((a, b) => a - b);
      const p50 = percentile(times, 0.5);
      const p95 = percentile(times, 0.95);
      return {
        strategy,
        volume,
        batchSize,
        p50Ms: Number(p50.toFixed(3)),
        p95Ms: Number(p95.toFixed(3)),
        statements: samples[0]!.statements,
        maxPayloadBytes: Math.max(...samples.map((sample) => sample.payloadBytes)),
        maxHeapDeltaBytes: Math.max(
          ...samples.map((sample) => sample.heapDeltaBytes),
        ),
        maxRssDeltaBytes: Math.max(
          ...samples.map((sample) => sample.rssDeltaBytes),
        ),
      };
    }

    function percentile(values: number[], percentileValue: number) {
      return values[Math.ceil(values.length * percentileValue) - 1] ?? 0;
    }

    async function explain(query: Prisma.Sql) {
      const rows = await prisma.$queryRaw<Array<{ 'QUERY PLAN': unknown }>>(
        Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`,
      );
      const rawPlan = rows[0]?.['QUERY PLAN'];
      const document = (rawPlan as ExplainDocument[] | undefined)?.[0];
      if (!document) throw new Error('PostgreSQL returned no EXPLAIN document.');

      const nodes: ExplainNode[] = [];
      const visit = (node: ExplainNode) => {
        nodes.push(node);
        node.Plans?.forEach(visit);
      };
      visit(document.Plan);
      return {
        planningMs: document['Planning Time'],
        executionMs: document['Execution Time'],
        sharedHitBlocks: nodes.reduce(
          (total, node) => total + (node['Shared Hit Blocks'] ?? 0),
          0,
        ),
        sharedReadBlocks: nodes.reduce(
          (total, node) => total + (node['Shared Read Blocks'] ?? 0),
          0,
        ),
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

    async function assertDisposableDatabase() {
      const rows = await prisma.$queryRaw<Array<{ databaseName: string }>>(
        Prisma.sql`SELECT current_database() AS "databaseName"`,
      );
      const databaseName = rows[0]?.databaseName;
      if (!databaseName?.startsWith('crm_task5_isolated_')) {
        throw new Error(
          `Dispatch benchmark requires crm_task5_isolated_*, got ${databaseName ?? 'unknown'}.`,
        );
      }
    }

    async function seedDataset(volume: Dataset['volume']): Promise<Dataset> {
      const first = await prisma.whatsAppConnection.create({
        data: connectionData(`volume-${volume}-original`),
      });
      const second = await prisma.whatsAppConnection.create({
        data: connectionData(`volume-${volume}-current`),
      });
      const cases = Array.from({ length: 25 }, (_, index) => ({
        predecessorConversationId: randomUUID(),
        clientId: randomUUID(),
        phoneNormalized: `5544996${String(index).padStart(6, '0')}`,
      }));

      for (let offset = 0; offset < volume; offset += 5_000) {
        const chunkSize = Math.min(5_000, volume - offset);
        await prisma.messageDispatch.createMany({
          data: Array.from({ length: chunkSize }, (_, chunkIndex) => {
            const index = offset + chunkIndex;
            return {
              whatsAppConnectionId: index % 2 === 0 ? first.id : second.id,
              phone: `55117${String(index).padStart(7, '0')}`,
              body: 'synthetic task5 benchmark dispatch',
              origin: index % 2 === 0 ? ('BILLING' as const) : ('RECOVERY' as const),
              status:
                index % 4 === 0 ? ('FAILED' as const) : ('SCHEDULED' as const),
              attempts: index % 4 === 0 ? 1 : 0,
              errorCode:
                index % 4 === 0 ? 'PROVIDER_TEMPORARY_ERROR' : null,
              requestId: `task5-${volume}-${randomUUID()}`,
            };
          }),
        });
      }

      return {
        volume,
        connectionIds: [first.id, second.id],
        cases,
      };
    }

    function connectionData(label: string) {
      return {
        name: `Task5 benchmark ${label} ${randomUUID()}`,
        providerUserId: `task5-benchmark-user-${randomUUID()}`,
        providerInstanceName: `task5-benchmark-instance-${randomUUID()}`,
        providerTokenEncrypted: 'isolated-encrypted-token',
        status: 'CONNECTED' as const,
        connected: true,
        loggedIn: true,
        webhookConfigured: true,
      };
    }
  },
);
