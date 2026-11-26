import { Prisma, PrismaClient } from '@prisma/client';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const runDatabaseTests = process.env.RUN_DATABASE_DIAGNOSTIC_TESTS === '1';
const fixture = join(
  __dirname,
  'whatsapp-recovery-diagnostic-coordination-process.fixture.ts',
);
const referenceKey = 'task8e-multiprocess-reference-key-minimum-32-characters';

interface StartedProcess {
  child: ChildProcess;
  completed: Promise<{ code: number | null; stderr: string; stdout: string }>;
  waitForLine: (line: string) => Promise<void>;
}

describe.skipIf(!runDatabaseTests)(
  'WhatsApp recovery diagnostic multiprocess PostgreSQL coordination',
  () => {
    const prisma = new PrismaClient();
    const activeChildren = new Set<ChildProcess>();

    beforeAll(async () => prisma.$connect());

    afterEach(async () => {
      for (const child of activeChildren) child.kill('SIGKILL');
      activeChildren.clear();
      await prisma.$executeRaw(
        Prisma.sql`DELETE FROM "whatsapp_recovery_diagnostic_throttles"`,
      );
    });

    afterAll(async () => prisma.$disconnect());

    it('admits exactly four of 24 simultaneous attempts across independent processes', async () => {
      const adminId = randomUUID();
      const runs = Array.from({ length: 24 }, () => start('rate', adminId));
      const results = await Promise.all(runs.map((run) => run.completed));

      expect(
        results.every((result) => result.code === 0),
        JSON.stringify(results),
      ).toBe(true);
      expect(results.filter((result) => result.stdout.includes('ADMITTED'))).toHaveLength(4);
      expect(results.filter((result) => result.stdout.includes('REJECTED'))).toHaveLength(20);
    }, 60_000);

    it('releases the per-admin lock after SIGKILL without losing rate state', async () => {
      const adminId = randomUUID();
      const holder = start('hold', adminId);
      await holder.waitForLine('LOCKED');

      const duplicate = await start('attempt', adminId).completed;
      expect(duplicate.code).toBe(0);
      expect(duplicate.stdout).toContain('REJECTED');
      holder.child.kill('SIGKILL');
      await holder.completed;

      await expect(attemptUntilAcquired(adminId)).resolves.toBeUndefined();
    }, 30_000);

    it('allows only two global holders and recovers both slots after crashes', async () => {
      const first = start('hold', randomUUID());
      const second = start('hold', randomUUID());
      await Promise.all([
        first.waitForLine('LOCKED'),
        second.waitForLine('LOCKED'),
      ]);

      const thirdAdmin = randomUUID();
      const exhausted = await start('attempt', thirdAdmin).completed;
      expect(exhausted.code).toBe(0);
      expect(exhausted.stdout).toContain('REJECTED');

      first.child.kill('SIGKILL');
      second.child.kill('SIGKILL');
      await Promise.all([first.completed, second.completed]);
      await expect(attemptUntilAcquired(thirdAdmin)).resolves.toBeUndefined();
    }, 30_000);

    function start(mode: 'attempt' | 'hold' | 'rate', adminId: string): StartedProcess {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', fixture, mode, adminId],
        {
          cwd: join(__dirname, '../..'),
          env: {
            ...process.env,
            WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY: referenceKey,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      activeChildren.add(child);
      let stdout = '';
      let stderr = '';
      const lineWaiters = new Map<string, Array<() => void>>();
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        for (const [line, waiters] of lineWaiters) {
          if (!stdout.includes(line)) continue;
          waiters.splice(0).forEach((resolve) => resolve());
          lineWaiters.delete(line);
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const completed = new Promise<{
        code: number | null;
        stderr: string;
        stdout: string;
      }>((resolve) => {
        child.once('exit', (code) => {
          activeChildren.delete(child);
          resolve({ code, stderr, stdout });
        });
      });
      return {
        child,
        completed,
        waitForLine: (line) => {
          if (stdout.includes(line)) return Promise.resolve();
          return new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(
              () => reject(new Error(`Timed out waiting for child output: ${line}\n${stderr}`)),
              20_000,
            );
            const wrapped = () => {
              clearTimeout(timeout);
              resolve();
            };
            const waiters = lineWaiters.get(line) ?? [];
            waiters.push(wrapped);
            lineWaiters.set(line, waiters);
          });
        },
      };
    }

    async function attemptUntilAcquired(adminId: string) {
      const deadline = Date.now() + 10_000;
      do {
        const result = await start('attempt', adminId).completed;
        expect(result.code).toBe(0);
        if (result.stdout.includes('ACQUIRED')) return;
        expect(result.stdout).toContain('REJECTED');
        await new Promise((resolve) => setTimeout(resolve, 50));
      } while (Date.now() < deadline);
      throw new Error('PostgreSQL advisory lock was not recovered after process death.');
    }
  },
);
