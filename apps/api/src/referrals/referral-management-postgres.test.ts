import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseBusinessDate } from '../clients/utils/business-date';
import { inspectReferralSchema67 } from '../../prisma/inspect-referral-schema67';
import { ReceivableCycleService } from '../receivable-cycle/receivable-cycle.service';
import { ReferralReconciliationService } from './referral-reconciliation.service';
import { ReferralContingencyReplayService } from './referral-contingency-replay.service';
import { activateReferralContingency } from './referral-runtime-control';
import { inspectReferralRollbackCompatibility } from './referral-rollback-preflight';
import { ReferralsService } from './referrals.service';

const runDatabaseTests = process.env.RUN_DATABASE_TESTS === '1';

describe.skipIf(!runDatabaseTests)('Referral management PostgreSQL concurrency', () => {
  const prisma = new PrismaClient();
  const created = {
    clients: new Set<string>(),
    plans: new Set<string>(),
    users: new Set<string>(),
  };

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterEach(async () => {
    const clientIds = [...created.clients];
    await prisma.referralContingencyEvent.deleteMany();
    await prisma.referral.deleteMany({
      where: {
        OR: [{ referredClientId: { in: clientIds } }, { referrerClientId: { in: clientIds } }],
      },
    });
    await prisma.clientEvent.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.receivable.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.clientReference.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
    await prisma.user.deleteMany({ where: { id: { in: [...created.users] } } });
    await prisma.plan.deleteMany({ where: { id: { in: [...created.plans] } } });
    await prisma.referralRuntimeControl.update({
      where: { id: 'GLOBAL' },
      data: {
        state: 'NORMAL',
        contingencyActivatedAt: null,
        replayStartedAt: null,
        normalActivatedAt: new Date(),
      },
    });
    created.clients.clear();
    created.plans.clear();
    created.users.clear();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it.each([
    ['apply-first', true],
    ['cancel-first', false],
  ] as const)('keeps apply and cancel mutually exclusive (%s)', async (_label, applyFirst) => {
    const fixture = await createFixture();
    const service = createService();
    const apply = () => service.applyReward(fixture.referralId, {}, fixture.actorId);
    const cancel = () =>
      service.cancel(fixture.referralId, { reason: 'Cancelamento concorrente.' }, fixture.actorId);

    const outcomes = applyFirst
      ? await Promise.allSettled([apply(), cancel()])
      : await Promise.allSettled([cancel(), apply()]);
    const referral = await prisma.referral.findUniqueOrThrow({
      where: { id: fixture.referralId },
      include: { history: true },
    });

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(rejected?.status).toBe('rejected');
    if (rejected?.status !== 'rejected') throw new Error('Expected one rejected transition.');
    expect(rejected.reason).toBeInstanceOf(ConflictException);
    expect(['REWARDED', 'CANCELED']).toContain(referral.status);
    expect(referral.history.filter((entry) => entry.action === 'REWARD_APPLIED')).toHaveLength(
      referral.status === 'REWARDED' ? 1 : 0,
    );
    expect(referral.history.filter((entry) => entry.action === 'CANCELED')).toHaveLength(
      referral.status === 'CANCELED' ? 1 : 0,
    );
  });

  it('applies FREE_MONTH atomically and preserves a January 31 billing anchor', async () => {
    const fixture = await createFixture({ rewardType: 'FREE_MONTH' });
    const service = createService();

    await service.applyReward(
      fixture.referralId,
      { clientReferenceId: fixture.referrerReferenceId },
      fixture.actorId,
    );

    const [referral, reference, nextReceivables] = await Promise.all([
      prisma.referral.findUniqueOrThrow({ where: { id: fixture.referralId } }),
      prisma.clientReference.findUniqueOrThrow({ where: { id: fixture.referrerReferenceId } }),
      prisma.receivable.findMany({
        where: { clientReferenceId: fixture.referrerReferenceId, purpose: 'RENEWAL' },
      }),
    ]);

    expect(referral).toMatchObject({
      status: 'REWARDED',
      appliedPreviousDueDate: parseBusinessDate('2026-01-31'),
      appliedNewDueDate: parseBusinessDate('2026-02-28'),
    });
    expect(reference.dueDate).toEqual(parseBusinessDate('2026-02-28'));
    expect(nextReceivables).toHaveLength(1);
    expect(nextReceivables[0]).toMatchObject({
      dueDate: parseBusinessDate('2026-02-28'),
      status: 'PENDENTE',
    });
  });

  it('rolls back the FREE_MONTH claim and due-date change when cycle generation fails', async () => {
    const fixture = await createFixture({ rewardType: 'FREE_MONTH' });
    const failingCycle = {
      cancelPendingCurrentCycleReceivable: () => Promise.resolve(null),
      ensureCurrentCycleReceivable: () => Promise.reject(new Error('forced cycle failure')),
    };
    const service = new ReferralsService(prisma as never, failingCycle as never);

    await expect(
      service.applyReward(
        fixture.referralId,
        { clientReferenceId: fixture.referrerReferenceId },
        fixture.actorId,
      ),
    ).rejects.toThrow('forced cycle failure');

    await expect(
      prisma.referral.findUniqueOrThrow({ where: { id: fixture.referralId } }),
    ).resolves.toMatchObject({ status: 'QUALIFIED', appliedAt: null });
    await expect(
      prisma.clientReference.findUniqueOrThrow({ where: { id: fixture.referrerReferenceId } }),
    ).resolves.toMatchObject({ dueDate: parseBusinessDate('2026-01-31') });
    await expect(
      prisma.referralHistory.count({
        where: { referralId: fixture.referralId, action: 'REWARD_APPLIED' },
      }),
    ).resolves.toBe(0);
  });

  it('serializes manual creation behind an in-flight initial payment and still qualifies once', async () => {
    const fixture = await createFixture();
    await prisma.referral.delete({ where: { id: fixture.referralId } });
    const referredReference = await prisma.clientReference.update({
      where: { id: fixture.referredClientReferenceId },
      data: { status: 'PENDENTE_PAGAMENTO' },
    });
    const receivable = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: referredReference.id,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Referral concurrency audit',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PENDENTE',
      },
    });
    const service = createService();
    let releasePayment!: () => void;
    const paymentMayCommit = new Promise<void>((resolve) => {
      releasePayment = resolve;
    });
    let paymentLocked!: () => void;
    const paymentHasLock = new Promise<void>((resolve) => {
      paymentLocked = resolve;
    });

    const payment = prisma.$transaction(async (tx) => {
      await tx.receivable.update({
        where: { id: receivable.id },
        data: { status: 'PAGO', paidAt: parseBusinessDate('2026-01-31') },
      });
      await tx.clientReference.update({
        where: { id: referredReference.id },
        data: { status: 'ATIVO' },
      });
      await service.qualifyAfterInitialActivation(
        tx,
        fixture.referredClientId,
        referredReference.id,
        receivable.id,
        fixture.actorId,
      );
      paymentLocked();
      await paymentMayCommit;
    });
    await paymentHasLock;

    let creationSettled = false;
    const creation = service
      .createManual(
        {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: referredReference.id,
          referrerClientId: fixture.referrerClientId,
          rewardType: 'FREE_MONTH',
        },
        fixture.actorId,
      )
      .finally(() => {
        creationSettled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(creationSettled).toBe(false);

    releasePayment();
    await payment;
    await expect(creation).resolves.toMatchObject({
      status: 'QUALIFIED',
      qualificationReceivableId: receivable.id,
    });
    await expect(
      prisma.referralHistory.count({
        where: { referralId: fixture.referralId, action: 'QUALIFIED' },
      }),
    ).resolves.toBe(0);
    const createdReferral = await prisma.referral.findFirstOrThrow({
      where: { referredClientReferenceId: referredReference.id, deletedAt: null },
      include: { history: true },
    });
    expect(createdReferral.history.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['CREATED', 'QUALIFIED']),
    );
    expect(createdReferral.history).toHaveLength(2);
  });

  it('allows independent referrals for different references and rejects a duplicate target', async () => {
    const fixture = await createFixture();
    const secondReference = await createReferredReference(fixture, 'SECOND');

    await expect(
      prisma.referral.create({
        data: {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: secondReference.id,
          referrerClientId: fixture.referrerClientId,
          rewardType: 'CREDIT',
          rewardValue: 10,
          createdByUserId: fixture.actorId,
        },
      }),
    ).resolves.toMatchObject({ referredClientReferenceId: secondReference.id });

    await expect(
      prisma.referral.create({
        data: {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: secondReference.id,
          referrerClientId: fixture.referrerClientId,
          rewardType: 'CUSTOM',
          rewardDescription: 'Duplicada',
          createdByUserId: fixture.actorId,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows only one winner when two manual creations target the same reference', async () => {
    const fixture = await createFixture();
    await prisma.referral.delete({ where: { id: fixture.referralId } });
    const service = createService();
    const payload = {
      referredClientId: fixture.referredClientId,
      referredClientReferenceId: fixture.referredClientReferenceId,
      referrerClientId: fixture.referrerClientId,
      rewardType: 'FREE_MONTH' as const,
    };

    const outcomes = await Promise.allSettled([
      service.createManual(payload, fixture.actorId),
      service.createManual(payload, fixture.actorId),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    await expect(
      prisma.referral.count({
        where: { referredClientReferenceId: fixture.referredClientReferenceId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.referralHistory.count({
        where: {
          referral: { referredClientReferenceId: fixture.referredClientReferenceId },
          action: 'CREATED',
        },
      }),
    ).resolves.toBe(1);
  });

  it('keeps a canceled referral occupying its exact reference', async () => {
    const fixture = await createFixture();
    const service = createService();

    await service.cancel(
      fixture.referralId,
      { reason: 'Cancelamento preserva a referencia.' },
      fixture.actorId,
    );

    await expect(
      service.createManual(
        {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: fixture.referredClientReferenceId,
          referrerClientId: fixture.referrerClientId,
          rewardType: 'FREE_MONTH',
        },
        fixture.actorId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('releases a canceled reference only after audited soft deletion', async () => {
    const fixture = await createFixture();
    const service = createService();
    const canceled = await service.cancel(
      fixture.referralId,
      { reason: 'Cadastro manual incorreto.' },
      fixture.actorId,
    );

    await service.delete(
      fixture.referralId,
      {
        reason: 'Liberar referencia apos revisao administrativa.',
        expectedUpdatedAt: canceled.updatedAt,
      },
      fixture.actorId,
    );

    const recreated = await service.createManual(
      {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: fixture.referrerClientId,
        rewardType: 'FREE_MONTH',
      },
      fixture.actorId,
    );

    expect(recreated).toMatchObject({
      referredClientReferenceId: fixture.referredClientReferenceId,
      deletedAt: null,
    });
    await expect(
      prisma.referral.count({
        where: {
          referredClientReferenceId: fixture.referredClientReferenceId,
          deletedAt: null,
        },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.referralHistory.count({
        where: { referralId: fixture.referralId, action: 'DELETED' },
      }),
    ).resolves.toBe(1);
  });

  it('transfers one paid qualification to a recreated referral without duplicating evidence', async () => {
    const fixture = await createFixture();
    const service = createService();
    const evidence = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Qualification transfer evidence',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });
    const qualified = await prisma.referral.update({
      where: { id: fixture.referralId },
      data: { qualificationReceivableId: evidence.id },
    });
    const deleted = await service.delete(
      fixture.referralId,
      {
        reason: 'Indicador incorreto; preservar qualificacao paga.',
        expectedUpdatedAt: qualified.updatedAt.toISOString(),
      },
      fixture.actorId,
    );
    expect(deleted.status).toBe('QUALIFIED');

    const recreated = await service.createManual(
      {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: fixture.referrerClientId,
        rewardType: 'FREE_MONTH',
      },
      fixture.actorId,
    );

    expect(recreated).toMatchObject({
      status: 'QUALIFIED',
      qualificationReceivableId: evidence.id,
      supersedesReferralId: fixture.referralId,
    });
    await expect(
      prisma.referral.count({ where: { qualificationReceivableId: evidence.id } }),
    ).resolves.toBe(1);
    await expect(
      prisma.referralHistory.count({
        where: { action: 'QUALIFICATION_TRANSFERRED', referralId: recreated.id },
      }),
    ).resolves.toBe(1);
  });

  it('transfers paid qualification through A -> B -> C only for the same parties', async () => {
    const fixture = await createFixture();
    const service = createService();
    const evidence = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Successive transfer evidence',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });
    const a = await prisma.referral.update({
      where: { id: fixture.referralId },
      data: { qualificationReceivableId: evidence.id },
    });
    await service.delete(
      a.id,
      { reason: 'Arquivar A.', expectedUpdatedAt: a.updatedAt.toISOString() },
      fixture.actorId,
    );
    const b = await service.createManual(
      {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: fixture.referrerClientId,
        rewardType: 'CREDIT',
        rewardValue: 25,
      },
      fixture.actorId,
    );
    await service.delete(
      b.id,
      { reason: 'Arquivar B.', expectedUpdatedAt: b.updatedAt },
      fixture.actorId,
    );
    const c = await service.createManual(
      {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: fixture.referrerClientId,
        rewardType: 'CREDIT',
        rewardValue: 25,
      },
      fixture.actorId,
    );

    expect(c).toMatchObject({
      status: 'QUALIFIED',
      qualificationReceivableId: evidence.id,
      supersedesReferralId: b.id,
    });
    await expect(
      prisma.referral.count({ where: { qualificationReceivableId: evidence.id } }),
    ).resolves.toBe(1);
    await expect(service.applyReward(a.id, {}, fixture.actorId)).rejects.toThrow(
      'Indicacao nao encontrada',
    );
    await expect(service.applyReward(b.id, {}, fixture.actorId)).rejects.toThrow(
      'Indicacao nao encontrada',
    );
    await expect(service.applyReward(c.id, {}, fixture.actorId)).resolves.toMatchObject({
      status: 'REWARDED',
    });
    await expect(
      prisma.referral.count({
        where: { status: 'REWARDED', referredClientId: fixture.referredClientId },
      }),
    ).resolves.toBe(1);
  });

  it('rejects paid qualification transfer to a different referrer', async () => {
    const fixture = await createFixture();
    const service = createService();
    const evidence = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Owned qualification evidence',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });
    const qualified = await prisma.referral.update({
      where: { id: fixture.referralId },
      data: { qualificationReceivableId: evidence.id },
    });
    await service.delete(
      qualified.id,
      {
        reason: 'Arquivar sem ceder evidencia.',
        expectedUpdatedAt: qualified.updatedAt.toISOString(),
      },
      fixture.actorId,
    );
    const otherReferrer = await createClient(
      fixture.planId,
      `OTHER-REF-${randomUUID()}`,
      `55${Math.floor(100000000000 + Math.random() * 899999999999)}`,
      'ATIVO',
    );

    await expect(
      service.createManual(
        {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: fixture.referredClientReferenceId,
          referrerClientId: otherReferrer.id,
          rewardType: 'FREE_MONTH',
        },
        fixture.actorId,
      ),
    ).rejects.toThrow('A qualificacao paga pertence a outro indicador');
    await expect(
      prisma.referral.count({ where: { qualificationReceivableId: evidence.id } }),
    ).resolves.toBe(1);
    await expect(
      prisma.referral.count({
        where: { referredClientReferenceId: fixture.referredClientReferenceId, deletedAt: null },
      }),
    ).resolves.toBe(0);
  });

  it('does not emit operational qualification after concurrent soft deletion', async () => {
    const fixture = await createFixture();
    const service = createService();
    const pending = await prisma.referral.update({
      where: { id: fixture.referralId },
      data: { status: 'PENDING', qualifiedAt: null },
    });
    const evidence = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Delete versus qualify evidence',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });

    await Promise.allSettled([
      service.delete(
        pending.id,
        { reason: 'Exclusao concorrente.', expectedUpdatedAt: pending.updatedAt.toISOString() },
        fixture.actorId,
      ),
      prisma.$transaction((tx) =>
        service.qualifyAfterInitialActivation(
          tx,
          fixture.referredClientId,
          fixture.referredClientReferenceId,
          evidence.id,
          fixture.actorId,
        ),
      ),
    ]);
    const final = await prisma.referral.findUniqueOrThrow({ where: { id: pending.id } });
    if (final.deletedAt) {
      expect(final.status).toBe('PENDING');
      await expect(
        prisma.referralHistory.count({ where: { referralId: pending.id, action: 'QUALIFIED' } }),
      ).resolves.toBe(0);
    } else {
      expect(final).toMatchObject({ status: 'QUALIFIED', qualificationReceivableId: evidence.id });
    }
  });

  it('keeps administrative cancellation and soft deletion mutually exclusive', async () => {
    const fixture = await createFixture();
    const service = createService();
    const current = await prisma.referral.findUniqueOrThrow({ where: { id: fixture.referralId } });
    const outcomes = await Promise.allSettled([
      service.cancel(current.id, { reason: 'Cancelamento concorrente auditado.' }, fixture.actorId),
      service.delete(
        current.id,
        {
          reason: 'Exclusao concorrente auditada.',
          expectedUpdatedAt: current.updatedAt.toISOString(),
        },
        fixture.actorId,
      ),
    ]);
    const final = await prisma.referral.findUniqueOrThrow({ where: { id: current.id } });

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    if (final.deletedAt) {
      expect(final.status).toBe('QUALIFIED');
      await expect(
        prisma.referralHistory.count({ where: { referralId: current.id, action: 'CANCELED' } }),
      ).resolves.toBe(0);
    } else {
      expect(final.status).toBe('CANCELED');
      await expect(
        prisma.referralHistory.count({ where: { referralId: current.id, action: 'DELETED' } }),
      ).resolves.toBe(0);
    }
  });

  it('does not reconcile an indication after concurrent soft deletion', async () => {
    const fixture = await createFixture();
    const service = createService();
    const reconciliation = new ReferralReconciliationService(prisma as never, service);
    const pending = await prisma.referral.update({
      where: { id: fixture.referralId },
      data: { status: 'PENDING', qualifiedAt: null },
    });
    await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Delete versus reconciliation evidence',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });

    await Promise.allSettled([
      reconciliation.apply(pending.id, fixture.actorId),
      service.delete(
        pending.id,
        {
          reason: 'Exclusao durante reconciliacao.',
          expectedUpdatedAt: pending.updatedAt.toISOString(),
        },
        fixture.actorId,
      ),
    ]);
    const final = await prisma.referral.findUniqueOrThrow({ where: { id: pending.id } });
    if (final.deletedAt) {
      expect(final.status).toBe('PENDING');
      await expect(
        prisma.referralHistory.count({ where: { referralId: pending.id, action: 'QUALIFIED' } }),
      ).resolves.toBe(0);
    } else {
      expect(final.status).toBe('QUALIFIED');
    }
  });

  it('keeps legacy rollback forbidden before and after the first soft delete', async () => {
    const before = await inspectReferralRollbackCompatibility(prisma);
    expect(before).toMatchObject({
      legacyRuntimeSafe: false,
      operationalDecision: 'DIAGNOSTIC_ONLY',
      requiredRollbackRuntime: 'SCHEMA_67_AWARE_CONTINGENCY_REQUIRED',
    });
    const fixture = await createFixture();
    const current = await prisma.referral.findUniqueOrThrow({ where: { id: fixture.referralId } });
    await createService().delete(
      fixture.referralId,
      {
        reason: 'Ativar fronteira schema-aware.',
        expectedUpdatedAt: current.updatedAt.toISOString(),
      },
      fixture.actorId,
    );

    await expect(inspectReferralRollbackCompatibility(prisma)).resolves.toMatchObject({
      legacyRuntimeSafe: false,
      operationalDecision: 'DIAGNOSTIC_ONLY',
      requiredRollbackRuntime: 'SCHEMA_67_AWARE_CONTINGENCY_REQUIRED',
      archivedReferralCount: 1,
    });
  });

  it('keeps reward application and soft deletion mutually exclusive', async () => {
    const fixture = await createFixture({ rewardType: 'FREE_MONTH' });
    const service = createService();
    const current = await prisma.referral.findUniqueOrThrow({ where: { id: fixture.referralId } });

    const outcomes = await Promise.allSettled([
      service.applyReward(
        fixture.referralId,
        { clientReferenceId: fixture.referrerReferenceId },
        fixture.actorId,
      ),
      service.delete(
        fixture.referralId,
        {
          reason: 'Exclusao concorrente controlada.',
          expectedUpdatedAt: current.updatedAt.toISOString(),
        },
        fixture.actorId,
      ),
    ]);
    const referral = await prisma.referral.findUniqueOrThrow({ where: { id: fixture.referralId } });

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    if (referral.status === 'REWARDED') {
      expect(referral.deletedAt).toBeNull();
      expect(referral.appliedAt).not.toBeNull();
    } else {
      expect(referral.status).toBe('QUALIFIED');
      expect(referral.deletedAt).not.toBeNull();
      expect(referral.appliedAt).toBeNull();
    }
  });

  it('cancels only the referral attached to the requested reference', async () => {
    const fixture = await createFixture();
    await prisma.referral.update({
      where: { id: fixture.referralId },
      data: { status: 'PENDING', qualifiedAt: null },
    });
    const otherReference = await createReferredReference(fixture, 'ISOLATED-CANCEL');
    const otherReferral = await prisma.referral.create({
      data: {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: otherReference.id,
        referrerClientId: fixture.referrerClientId,
        status: 'PENDING',
        rewardType: 'FREE_MONTH',
        createdByUserId: fixture.actorId,
      },
    });

    await prisma.$transaction((tx) =>
      createService().cancelPendingForReferenceBeforePayment(
        tx,
        fixture.referredClientId,
        fixture.referredClientReferenceId,
        'Referencia cancelada.',
        fixture.actorId,
      ),
    );

    await expect(
      prisma.referral.findUniqueOrThrow({ where: { id: fixture.referralId } }),
    ).resolves.toMatchObject({ status: 'CANCELED' });
    await expect(
      prisma.referral.findUniqueOrThrow({ where: { id: otherReferral.id } }),
    ).resolves.toMatchObject({ status: 'PENDING' });
  });

  it('enforces reference deletion protection at the database boundary', async () => {
    const fixture = await createFixture();

    await expect(
      prisma.clientReference.delete({ where: { id: fixture.referredClientReferenceId } }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('rejects a reference target that belongs to another client', async () => {
    const fixture = await createFixture();

    await expect(
      prisma.referral.create({
        data: {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: fixture.referrerReferenceId,
          referrerClientId: fixture.referrerClientId,
          rewardType: 'FREE_MONTH',
          createdByUserId: fixture.actorId,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('does not qualify a referral with payment from another reference of the same client', async () => {
    const fixture = await createFixture();
    await prisma.referral.update({
      where: { id: fixture.referralId },
      data: { status: 'PENDING', qualifiedAt: null },
    });
    const otherReference = await createReferredReference(fixture, 'OTHER');
    await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: otherReference.id,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Other reference activation',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });
    const referrals = createService();
    const reconciliation = new ReferralReconciliationService(prisma as never, referrals);

    await expect(reconciliation.apply(fixture.referralId, fixture.actorId)).resolves.toMatchObject({
      applied: false,
      candidate: { eligible: false, initialActivationReceivableId: null },
    });
    await expect(
      prisma.referral.findUniqueOrThrow({ where: { id: fixture.referralId } }),
    ).resolves.toMatchObject({ status: 'PENDING', qualificationReceivableId: null });
  });

  it('blocks a new targeted referral while an unresolved legacy referral is pending', async () => {
    const fixture = await createFixture();
    await prisma.referral.delete({ where: { id: fixture.referralId } });
    await prisma.referral.create({
      data: {
        referredClientId: fixture.referredClientId,
        referrerClientId: fixture.referrerClientId,
        status: 'PENDING',
        rewardType: 'FREE_MONTH',
        createdByUserId: fixture.actorId,
      },
    });

    await expect(
      createService().createManual(
        {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: fixture.referredClientReferenceId,
          referrerClientId: fixture.referrerClientId,
          rewardType: 'FREE_MONTH',
        },
        fixture.actorId,
      ),
    ).rejects.toThrow('Cliente possui indicacao legada pendente sem referencia definida.');
  });

  it('rolls back to the schema-67 contingency after delete, recreate and reward', async () => {
    const fixture = await createFixture({ rewardType: 'FREE_MONTH' });
    const qualification = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Qualification preserved through contingency rollback',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });
    await prisma.referral.update({
      where: { id: fixture.referralId },
      data: { qualificationReceivableId: qualification.id },
    });
    const candidate = createService();
    const first = await candidate.get(fixture.referralId);
    await candidate.delete(
      fixture.referralId,
      {
        reason: 'Preparar recriacao antes da contingencia.',
        expectedUpdatedAt: first.updatedAt,
      },
      fixture.actorId,
    );
    const recreated = await candidate.createManual(
      {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: fixture.referrerClientId,
        rewardType: 'FREE_MONTH',
      },
      fixture.actorId,
    );
    await candidate.applyReward(
      recreated.id,
      { clientReferenceId: fixture.referrerReferenceId },
      fixture.actorId,
    );

    const eventsBefore = await prisma.clientEvent.count({
      where: { clientId: { in: [fixture.referredClientId, fixture.referrerClientId] } },
    });
    await activateContingency();
    const contingency = createService('SCHEMA67_CONTINGENCY_READ_ONLY');

    await expect(contingency.list({ page: 1, pageSize: 20 })).resolves.toMatchObject({
      items: [expect.objectContaining({ id: recreated.id, status: 'REWARDED' })],
    });
    await expect(
      contingency.createManual(
        {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: fixture.referredClientReferenceId,
          referrerClientId: fixture.referrerClientId,
          rewardType: 'FREE_MONTH',
        },
        fixture.actorId,
      ),
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      contingency.qualifyAfterInitialActivation(
        prisma as never,
        fixture.referredClientId,
        fixture.referredClientReferenceId,
        qualification.id,
        fixture.actorId,
      ),
    ).resolves.toBeNull();
    await expect(
      contingency.cancelPendingForReferenceBeforePayment(
        prisma as never,
        fixture.referredClientId,
        fixture.referredClientReferenceId,
        'Contingencia nao altera indicacoes.',
        fixture.actorId,
      ),
    ).resolves.toBeNull();

    const referrals = await prisma.referral.findMany({
      where: { referredClientReferenceId: fixture.referredClientReferenceId },
      orderBy: { createdAt: 'asc' },
    });
    expect(referrals).toHaveLength(2);
    expect(referrals[0]).toMatchObject({
      id: fixture.referralId,
      qualificationReceivableId: null,
    });
    expect(referrals[0]?.deletedAt).toBeInstanceOf(Date);
    expect(referrals[1]).toMatchObject({
      id: recreated.id,
      deletedAt: null,
      status: 'REWARDED',
      qualificationReceivableId: qualification.id,
    });
    await expect(
      prisma.clientEvent.count({
        where: { clientId: { in: [fixture.referredClientId, fixture.referrerClientId] } },
      }),
    ).resolves.toBe(eventsBefore);
    await expect(prisma.referralContingencyEvent.count()).resolves.toBe(2);
  });

  it('persists, restarts and replays contingency creation and qualification exactly once', async () => {
    const fixture = await createFixture();
    await prisma.referral.delete({ where: { id: fixture.referralId } });
    await prisma.clientReference.update({
      where: { id: fixture.referredClientReferenceId },
      data: { status: 'PENDENTE_PAGAMENTO' },
    });
    const qualification = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Contingency durable replay qualification',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });
    await prisma.clientReference.update({
      where: { id: fixture.referredClientReferenceId },
      data: { status: 'ATIVO' },
    });
    await activateContingency();
    const contingency = createService('SCHEMA67_CONTINGENCY_READ_ONLY');
    const createInput = {
      referredClientId: fixture.referredClientId,
      referredClientReferenceId: fixture.referredClientReferenceId,
      referrerClientId: fixture.referrerClientId,
      rewardType: 'FREE_MONTH' as const,
      actorUserId: fixture.actorId,
    };

    await Promise.all([
      prisma.$transaction((tx) => contingency.createPending(tx, createInput)),
      prisma.$transaction((tx) => contingency.createPending(tx, createInput)),
    ]);
    await prisma.$transaction((tx) =>
      contingency.qualifyAfterInitialActivation(
        tx,
        fixture.referredClientId,
        fixture.referredClientReferenceId,
        qualification.id,
        fixture.actorId,
      ),
    );
    await expect(prisma.referralContingencyEvent.count()).resolves.toBe(2);

    const candidateAfterRestart = createService();
    const replayAfterRestart = new ReferralContingencyReplayService(
      prisma as never,
      candidateAfterRestart,
    );
    const concurrentReplay = new ReferralContingencyReplayService(
      prisma as never,
      candidateAfterRestart,
    );
    const replayResults = await Promise.all([
      replayAfterRestart.replay(1),
      concurrentReplay.replay(1),
    ]);
    expect(replayResults.map((result) => result.appliedCount).sort()).toEqual([1, 1]);
    await expect(replayAfterRestart.replay()).resolves.toMatchObject({
      appliedCount: 0,
      pending: 0,
    });

    const referral = await prisma.referral.findFirstOrThrow({
      where: { referredClientReferenceId: fixture.referredClientReferenceId, deletedAt: null },
      include: { history: true },
    });
    expect(referral).toMatchObject({
      status: 'QUALIFIED',
      qualificationReceivableId: qualification.id,
    });
    expect(referral.history.filter((entry) => entry.action === 'CREATED')).toHaveLength(1);
    expect(referral.history.filter((entry) => entry.action === 'QUALIFIED')).toHaveLength(1);
  });

  it('rolls back the journal atomically when the origin transaction fails', async () => {
    const fixture = await createFixture();
    await activateContingency();
    const contingency = createService('SCHEMA67_CONTINGENCY_READ_ONLY');

    await expect(
      prisma.$transaction(async (tx) => {
        await contingency.qualifyAfterInitialActivation(
          tx,
          fixture.referredClientId,
          fixture.referredClientReferenceId,
          randomUUID(),
          fixture.actorId,
        );
        throw new Error('forced origin rollback');
      }),
    ).rejects.toThrow('forced origin rollback');
    await expect(prisma.referralContingencyEvent.count()).resolves.toBe(0);
  });

  it('waits for an earlier uncommitted producer before replaying an inverted commit', async () => {
    const firstFixture = await createFixture();
    const secondFixture = await createFixture();
    await prisma.referral.deleteMany({
      where: { id: { in: [firstFixture.referralId, secondFixture.referralId] } },
    });
    await activateContingency();
    const contingency = createService('SCHEMA67_CONTINGENCY_READ_ONLY');
    let releaseFirst!: () => void;
    const firstMayCommit = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstInserted!: () => void;
    const firstHasInserted = new Promise<void>((resolve) => {
      firstInserted = resolve;
    });

    const first = prisma.$transaction(async (tx) => {
      await contingency.createPending(tx, {
        referredClientId: firstFixture.referredClientId,
        referredClientReferenceId: firstFixture.referredClientReferenceId,
        referrerClientId: firstFixture.referrerClientId,
        rewardType: 'FREE_MONTH',
        actorUserId: firstFixture.actorId,
      });
      firstInserted();
      await firstMayCommit;
    });
    await firstHasInserted;

    let secondSettled = false;
    const second = prisma
      .$transaction((tx) =>
        contingency.createPending(tx, {
          referredClientId: secondFixture.referredClientId,
          referredClientReferenceId: secondFixture.referredClientReferenceId,
          referrerClientId: secondFixture.referrerClientId,
          rewardType: 'FREE_MONTH',
          actorUserId: secondFixture.actorId,
        }),
      )
      .finally(() => {
        secondSettled = true;
      });

    await second;
    expect(secondSettled).toBe(true);

    let replaySettled = false;
    const replay = new ReferralContingencyReplayService(prisma as never, createService());
    const replayResult = replay.replay().finally(() => {
      replaySettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(replaySettled).toBe(false);
    releaseFirst();
    await first;
    await expect(replayResult).resolves.toMatchObject({ appliedCount: 2, pending: 0 });

    const events = await prisma.referralContingencyEvent.findMany({
      orderBy: { sequence: 'asc' },
    });
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.status === 'APPLIED')).toBe(true);
    expect(events.map((event) => event.payload)).toEqual([
      expect.objectContaining({ referredClientId: firstFixture.referredClientId }),
      expect.objectContaining({ referredClientId: secondFixture.referredClientId }),
    ]);
  });

  it('journals a live qualification during return to NORMAL and recovers it after creation', async () => {
    const fixture = await createFixture();
    await prisma.referral.delete({ where: { id: fixture.referralId } });
    const qualification = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Qualification while recovery fence is active',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });
    await activateContingency();
    const contingency = createService('SCHEMA67_CONTINGENCY_READ_ONLY');
    await prisma.$transaction((tx) =>
      contingency.createPending(tx, {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: fixture.referrerClientId,
        rewardType: 'FREE_MONTH',
        actorUserId: fixture.actorId,
      }),
    );

    const candidate = createService();
    await expect(
      candidate.createManual(
        {
          referredClientId: fixture.referredClientId,
          referredClientReferenceId: fixture.referredClientReferenceId,
          referrerClientId: fixture.referrerClientId,
          rewardType: 'FREE_MONTH',
        },
        fixture.actorId,
      ),
    ).rejects.toMatchObject({
      response: { code: 'REFERRAL_RECOVERY_IN_PROGRESS' },
      status: 503,
    });
    await prisma.$transaction((tx) =>
      candidate.qualifyAfterInitialActivation(
        tx,
        fixture.referredClientId,
        fixture.referredClientReferenceId,
        qualification.id,
        fixture.actorId,
      ),
    );
    await expect(prisma.referralContingencyEvent.count()).resolves.toBe(2);

    const replay = new ReferralContingencyReplayService(prisma as never, candidate);
    await expect(replay.replay()).resolves.toMatchObject({ appliedCount: 2, pending: 0 });
    await expect(
      prisma.referral.findFirstOrThrow({
        where: { referredClientReferenceId: fixture.referredClientReferenceId, deletedAt: null },
      }),
    ).resolves.toMatchObject({
      status: 'QUALIFIED',
      qualificationReceivableId: qualification.id,
    });
    await expect(
      prisma.referralRuntimeControl.findUniqueOrThrow({ where: { id: 'GLOBAL' } }),
    ).resolves.toMatchObject({ state: 'NORMAL' });
  });

  it('keeps a producer behind replay, journals it before final drain and resumes after restart', async () => {
    const fixture = await createFixture();
    await prisma.referral.delete({ where: { id: fixture.referralId } });
    const qualification = await prisma.receivable.create({
      data: {
        clientId: fixture.referredClientId,
        clientReferenceId: fixture.referredClientReferenceId,
        purpose: 'INITIAL_ACTIVATION',
        description: 'Qualification racing final replay drain',
        amount: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        status: 'PAGO',
        paidAt: parseBusinessDate('2026-01-31'),
      },
    });
    await activateContingency();
    const contingency = createService('SCHEMA67_CONTINGENCY_READ_ONLY');
    await prisma.$transaction((tx) =>
      contingency.createPending(tx, {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: fixture.referrerClientId,
        rewardType: 'FREE_MONTH',
        actorUserId: fixture.actorId,
      }),
    );

    const candidate = createService();
    const originalCreate = candidate.createPending.bind(candidate);
    let releaseReplay!: () => void;
    const replayMayCommit = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });
    let replayApplied!: () => void;
    const replayHasApplied = new Promise<void>((resolve) => {
      replayApplied = resolve;
    });
    candidate.createPending = async (...args: Parameters<ReferralsService['createPending']>) => {
      const result = await originalCreate(...args);
      replayApplied();
      await replayMayCommit;
      return result;
    };

    const firstProcess = new ReferralContingencyReplayService(prisma as never, candidate);
    const firstReplay = firstProcess.replay(1);
    await replayHasApplied;
    let producerSettled = false;
    const producer = prisma
      .$transaction((tx) =>
        candidate.qualifyAfterInitialActivation(
          tx,
          fixture.referredClientId,
          fixture.referredClientReferenceId,
          qualification.id,
          fixture.actorId,
        ),
      )
      .finally(() => {
        producerSettled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(producerSettled).toBe(false);
    releaseReplay();
    await firstReplay;
    await producer;

    await expect(
      prisma.referralRuntimeControl.findUniqueOrThrow({ where: { id: 'GLOBAL' } }),
    ).resolves.toMatchObject({ state: 'REPLAYING' });
    await expect(
      prisma.referralContingencyEvent.count({ where: { status: 'PENDING' } }),
    ).resolves.toBe(1);

    const afterRestart = new ReferralContingencyReplayService(prisma as never, createService());
    await expect(afterRestart.replay()).resolves.toMatchObject({ appliedCount: 1, pending: 0 });
    await expect(
      prisma.referral.findFirstOrThrow({
        where: { referredClientReferenceId: fixture.referredClientReferenceId, deletedAt: null },
      }),
    ).resolves.toMatchObject({
      status: 'QUALIFIED',
      qualificationReceivableId: qualification.id,
    });
  });

  it('replays contingency cancellation after creation in durable sequence order', async () => {
    const fixture = await createFixture();
    await prisma.referral.delete({ where: { id: fixture.referralId } });
    await activateContingency();
    const contingency = createService('SCHEMA67_CONTINGENCY_READ_ONLY');

    await prisma.$transaction((tx) =>
      contingency.createPending(tx, {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: fixture.referrerClientId,
        rewardType: 'FREE_MONTH',
        actorUserId: fixture.actorId,
      }),
    );
    await prisma.$transaction((tx) =>
      contingency.cancelPendingForReferenceBeforePayment(
        tx,
        fixture.referredClientId,
        fixture.referredClientReferenceId,
        'Cancelado durante contingencia.',
        fixture.actorId,
      ),
    );

    const candidate = createService();
    const replay = new ReferralContingencyReplayService(prisma as never, candidate);
    await expect(replay.replay()).resolves.toMatchObject({ appliedCount: 2, pending: 0 });
    await expect(
      prisma.referral.findFirstOrThrow({
        where: { referredClientReferenceId: fixture.referredClientReferenceId, deletedAt: null },
      }),
    ).resolves.toMatchObject({
      status: 'CANCELED',
      cancellationReason: 'Cancelado durante contingencia.',
    });
  });

  it('keeps a failed replay pending and resumes safely after restart', async () => {
    const fixture = await createFixture();
    const competingReferrer = await createClient(
      fixture.planId,
      `ALT-${randomUUID()}`,
      `55${String(Date.now()).slice(-11)}`,
      'ATIVO',
    );
    await activateContingency();
    const contingency = createService('SCHEMA67_CONTINGENCY_READ_ONLY');
    await prisma.$transaction((tx) =>
      contingency.createPending(tx, {
        referredClientId: fixture.referredClientId,
        referredClientReferenceId: fixture.referredClientReferenceId,
        referrerClientId: competingReferrer.id,
        rewardType: 'FREE_MONTH',
        actorUserId: fixture.actorId,
      }),
    );

    const firstProcess = new ReferralContingencyReplayService(prisma as never, createService());
    await expect(firstProcess.replay()).rejects.toThrow(
      'Evento de criacao conflita com outra indicacao ativa.',
    );
    await expect(prisma.referralContingencyEvent.findFirstOrThrow()).resolves.toMatchObject({
      status: 'PENDING',
      attempts: 1,
    });
    await expect(
      prisma.referralRuntimeControl.findUniqueOrThrow({ where: { id: 'GLOBAL' } }),
    ).resolves.toMatchObject({ state: 'REPLAYING' });

    await prisma.referral.update({
      where: { id: fixture.referralId },
      data: {
        deletedAt: new Date(),
        deletionReason: 'Resolver conflito antes de retomar replay.',
        deletedByUserId: fixture.actorId,
      },
    });
    const afterRestart = new ReferralContingencyReplayService(prisma as never, createService());
    await expect(afterRestart.replay()).resolves.toMatchObject({ appliedCount: 1, pending: 0 });
    await expect(
      prisma.referral.findFirstOrThrow({
        where: { referredClientReferenceId: fixture.referredClientReferenceId, deletedAt: null },
      }),
    ).resolves.toMatchObject({ referrerClientId: competingReferrer.id, status: 'PENDING' });
  });

  it('fails schema inspection closed when migration objects are partial', async () => {
    await expect(inspectReferralSchema67(prisma)).resolves.toMatchObject({
      state: 'SCHEMA_67_CONFIRMED',
    });
    await prisma.$executeRawUnsafe('DROP INDEX "referral_contingency_events_status_sequence_idx"');
    try {
      await expect(inspectReferralSchema67(prisma)).resolves.toMatchObject({
        migrationApplied: true,
        contingencyStatusIndex: false,
        state: 'INCOMPATIBLE_OR_PARTIAL',
      });
    } finally {
      await prisma.$executeRawUnsafe(
        'CREATE INDEX "referral_contingency_events_status_sequence_idx" ON "referral_contingency_events"("status", "sequence")',
      );
    }
  });

  function createService(runtimeMode: 'NORMAL' | 'SCHEMA67_CONTINGENCY_READ_ONLY' = 'NORMAL') {
    return new ReferralsService(prisma as never, new ReceivableCycleService(prisma as never), {
      get: () => runtimeMode,
    } as never);
  }

  async function activateContingency() {
    await prisma.$transaction((tx) => activateReferralContingency(tx));
  }

  async function createReferredReference(
    fixture: Awaited<ReturnType<typeof createFixture>>,
    label: string,
  ) {
    return prisma.clientReference.create({
      data: {
        clientId: fixture.referredClientId,
        reference: `${label}-${randomUUID()}`,
        planId: fixture.planId,
        recurringValue: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        billingAnchorDay: 31,
        billingNoticeDays: 3,
        status: 'ATIVO',
      },
    });
  }

  async function createFixture(options: { rewardType?: 'CREDIT' | 'FREE_MONTH' } = {}) {
    const suffix = randomUUID();
    const plan = await prisma.plan.create({
      data: {
        name: `Referral audit ${suffix}`,
        durationMonths: 1,
        defaultValue: 100,
      },
    });
    created.plans.add(plan.id);
    const actor = await prisma.user.create({
      data: {
        name: 'Referral audit actor',
        email: `referral-audit-${suffix}@example.invalid`,
        passwordHash: 'not-used',
      },
    });
    created.users.add(actor.id);
    const referrer = await createClient(plan.id, `REF-${suffix}`, '5511999990001', 'ATIVO');
    const referred = await createClient(plan.id, `IND-${suffix}`, '5511999990002', 'ATIVO');
    const referrerReference = await prisma.clientReference.create({
      data: {
        clientId: referrer.id,
        reference: referrer.reference,
        planId: plan.id,
        recurringValue: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        billingAnchorDay: 31,
        billingNoticeDays: 3,
        status: 'ATIVO',
      },
    });
    const referredReference = await prisma.clientReference.create({
      data: {
        clientId: referred.id,
        reference: referred.reference,
        planId: plan.id,
        recurringValue: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        billingAnchorDay: 31,
        billingNoticeDays: 3,
        status: 'ATIVO',
      },
    });
    const referral = await prisma.referral.create({
      data: {
        referredClientId: referred.id,
        referredClientReferenceId: referredReference.id,
        referrerClientId: referrer.id,
        status: 'QUALIFIED',
        rewardType: options.rewardType ?? 'CREDIT',
        rewardValue: options.rewardType === 'FREE_MONTH' ? null : 25,
        qualifiedAt: new Date(),
        createdByUserId: actor.id,
      },
    });

    return {
      actorId: actor.id,
      planId: plan.id,
      referralId: referral.id,
      referredClientId: referred.id,
      referredClientReferenceId: referredReference.id,
      referrerClientId: referrer.id,
      referrerReferenceId: referrerReference.id,
    };
  }

  async function createClient(
    planId: string,
    reference: string,
    phone: string,
    status: 'ATIVO' | 'PENDENTE_PAGAMENTO',
  ) {
    const client = await prisma.client.create({
      data: {
        name: `Referral audit ${reference}`,
        phone,
        phoneNormalized: phone,
        reference,
        planId,
        recurringValue: 100,
        dueDate: parseBusinessDate('2026-01-31'),
        billingAnchorDay: 31,
        billingNoticeDays: 3,
        status,
      },
    });
    created.clients.add(client.id);
    return client;
  }
});
