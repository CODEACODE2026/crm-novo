import { PrismaClient } from '@prisma/client';
import { WhatsAppRecoveryDiagnosticCoordinationService } from './whatsapp-recovery-diagnostic-coordination.service';

const [mode, adminId] = process.argv.slice(2);
const referenceKey = process.env.WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY;

if (!mode || !adminId || !referenceKey) {
  throw new Error('Missing coordination fixture arguments.');
}

const prisma = new PrismaClient();
const service = new WhatsAppRecoveryDiagnosticCoordinationService(
  prisma as never,
  {
    get: (key: string) => {
      if (key === 'WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY') {
        return referenceKey;
      }
      return process.env[key];
    },
  } as never,
);

async function run() {
  await prisma.$connect();
  try {
    if (mode === 'rate') {
      await service.consumeRateLimit(adminId!);
      process.stdout.write('ADMITTED\n');
      return;
    }

    if (mode === 'attempt') {
      await service.runExclusive(
        adminId!,
        { statementTimeoutMs: 5_000, transactionTimeoutMs: 8_000 },
        () => Promise.resolve('acquired'),
      );
      process.stdout.write('ACQUIRED\n');
      return;
    }

    if (mode === 'hold') {
      await service.runExclusive(
        adminId!,
        { statementTimeoutMs: 30_000, transactionTimeoutMs: 60_000 },
        async () => {
          process.stdout.write('LOCKED\n');
          await new Promise<never>(() => {
            setInterval(() => undefined, 1_000);
          });
        },
      );
      return;
    }

    throw new Error('Unknown coordination fixture mode.');
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'status' in error &&
      (error as { status?: unknown }).status === 429
    ) {
      process.stdout.write('REJECTED\n');
      return;
    }
    throw error;
  } finally {
    if (mode !== 'hold') await prisma.$disconnect();
  }
}

void run().catch((error: unknown) => {
  const message = error instanceof Error ? error.name : 'CoordinationFixtureError';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
