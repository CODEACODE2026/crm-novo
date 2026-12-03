import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BillingTemplateRenderer } from '../billing/billing-template-renderer';
import { RecoveryService } from './recovery.service';

describe.skipIf(process.env.RUN_DATABASE_TESTS !== '1')(
  'Recovery catch-up policy on PostgreSQL',
  () => {
    const prisma = new PrismaClient();
    const requestPrefix = 'recovery-policy-postgres:';

    const service = () =>
      new RecoveryService(
        prisma as never,
        { sendText: vi.fn() } as never,
        { decrypt: vi.fn(() => 'unused') } as never,
        { get: vi.fn(() => undefined) } as never,
        new BillingTemplateRenderer(),
        { assertAutomatedOutboundAllowed: vi.fn() } as never,
      );

    beforeAll(async () => {
      await prisma.$connect();
    });

    afterEach(async () => {
      await prisma.messageDispatch.deleteMany({
        where: { requestId: { startsWith: requestPrefix } },
      });
      await prisma.recoveryActivationPolicyEvent.deleteMany();
      await prisma.recoveryAutomationSettings.deleteMany({ where: { scope: 'global' } });
    });

    afterAll(async () => {
      await prisma.$disconnect();
    });

    it('persists and audits a fresh cutoff on every disabled-to-enabled transition', async () => {
      vi.useFakeTimers();
      const activatedAt = new Date('2026-12-03T12:00:00.000Z');
      vi.setSystemTime(activatedAt);

      await service().getSettings();
      await service().updateSettings({ enabled: true });

      const settings = await prisma.recoveryAutomationSettings.findUniqueOrThrow({
        where: { scope: 'global' },
      });
      const events = await prisma.recoveryActivationPolicyEvent.findMany({
        where: { settingsId: settings.id },
      });
      expect(settings).toMatchObject({ enabled: true, activationCutoffAt: activatedAt });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        previousEnabled: false,
        nextEnabled: true,
        activationCutoffAt: activatedAt,
      });
      vi.useRealTimers();
    });

    it('locks only the canary scheduled after cutoff and leaves old or competing rows untouched', async () => {
      const cutoff = new Date('2026-12-03T10:00:00.000Z');
      const now = new Date('2026-12-03T12:00:00.000Z');
      const expiresAt = new Date('2026-12-03T12:05:00.000Z');
      const createDispatch = (suffix: string, scheduledFor: Date) =>
        prisma.messageDispatch.create({
          data: {
            phone: '5511999999999',
            body: 'fixture sem envio remoto',
            origin: 'RECOVERY',
            status: 'SCHEDULED',
            requestId: `${requestPrefix}${suffix}`,
            idempotencyKey: `${requestPrefix}${suffix}`,
            scheduledFor,
            nextAttemptAt: scheduledFor,
          },
        });
      const old = await createDispatch('old', new Date('2026-12-03T09:00:00.000Z'));
      const canary = await createDispatch('canary', new Date('2026-12-03T11:00:00.000Z'));
      const competing = await createDispatch(
        'competing',
        new Date('2026-12-03T11:30:00.000Z'),
      );
      await prisma.recoveryAutomationSettings.create({
        data: {
          scope: 'global',
          enabled: true,
          activationCutoffAt: cutoff,
          canaryDispatchId: canary.id,
          canaryExpiresAt: expiresAt,
        },
      });

      const result = await service().processDue(now, 20, { automatic: true });
      const rows = await prisma.messageDispatch.findMany({
        where: { id: { in: [old.id, canary.id, competing.id] } },
        orderBy: { scheduledFor: 'asc' },
      });

      expect(result.processed).toBe(1);
      expect(rows.map(({ id, status, attempts }) => ({ id, status, attempts }))).toEqual([
        { id: old.id, status: 'SCHEDULED', attempts: 0 },
        { id: canary.id, status: 'IGNORED', attempts: 1 },
        { id: competing.id, status: 'SCHEDULED', attempts: 0 },
      ]);
    });
  },
);
