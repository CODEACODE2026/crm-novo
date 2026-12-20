import { randomUUID } from 'node:crypto';

import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FinanceService } from './finance.service';
import { ManualChargePayerType } from './dto/create-manual-charge.dto';

const runDatabaseTests = process.env.RUN_DATABASE_TESTS === '1';

describe.skipIf(!runDatabaseTests)('global manual PIX parity', () => {
  const prisma = new PrismaClient();
  let syntheticCredentialId = '';
  const created = {
    categories: new Set<string>(),
    users: new Set<string>(),
    plans: new Set<string>(),
    clients: new Set<string>(),
    connections: new Set<string>(),
    conversations: new Set<string>(),
  };

  beforeAll(async () => {
    await prisma.$connect();
    const credential = await prisma.paymentProviderCredential.create({
      data: {
        provider: 'FASTFLOW',
        environment: 'PRODUCTION',
        name: `PIX UNCERTAIN TEST ${randomUUID()}`,
        tokenEncrypted: 'synthetic-not-a-real-token',
        tokenLastFour: 'test',
        active: true,
        defaultForPix: false,
      },
    });
    syntheticCredentialId = credential.id;
  });

  afterEach(async () => {
    const clientIds = [...created.clients];
    const conversationIds = [...created.conversations];
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        'ALTER TABLE "manual_charge_conversation_attempt_events" DISABLE TRIGGER "manual_charge_attempt_events_append_only"',
      );
      await tx.manualChargeConversationAttemptEvent.deleteMany({
        where: { attempt: { conversationId: { in: conversationIds } } },
      });
      await tx.manualChargeConversationAttempt.deleteMany({
        where: { conversationId: { in: conversationIds } },
      });
      await tx.$executeRawUnsafe(
        'ALTER TABLE "manual_charge_conversation_attempt_events" ENABLE TRIGGER "manual_charge_attempt_events_append_only"',
      );
    });
    await prisma.messageDispatch.deleteMany({
      where: {
        OR: [
          { receivable: { clientId: { in: clientIds } } },
          { items: { some: { receivable: { clientId: { in: clientIds } } } } },
        ],
      },
    });
    await prisma.receivableAuditEvent.deleteMany({
      where: { receivable: { clientId: { in: clientIds } } },
    });
    await prisma.paymentIntentRemoteEvent.deleteMany({
      where: {
        paymentIntent: {
          OR: [
            { receivable: { clientId: { in: clientIds } } },
            { paymentGroup: { clientId: { in: clientIds } } },
          ],
        },
      },
    });
    await prisma.paymentOrphanWebhookEvent.deleteMany({
      where: {
        paymentIntent: {
          OR: [
            { receivable: { clientId: { in: clientIds } } },
            { paymentGroup: { clientId: { in: clientIds } } },
          ],
        },
      },
    });
    await prisma.pixAutomaticRecoveryJob.deleteMany({
      where: {
        paymentIntent: {
          OR: [
            { receivable: { clientId: { in: clientIds } } },
            { paymentGroup: { clientId: { in: clientIds } } },
          ],
        },
      },
    });
    await prisma.paymentIntentRecoveryReview.deleteMany({
      where: {
        paymentIntent: {
          OR: [
            { receivable: { clientId: { in: clientIds } } },
            { paymentGroup: { clientId: { in: clientIds } } },
          ],
        },
      },
    });
    await prisma.paymentIntent.deleteMany({
      where: {
        OR: [
          { receivable: { clientId: { in: clientIds } } },
          { paymentGroup: { clientId: { in: clientIds } } },
        ],
      },
    });
    await prisma.paymentGroupItem.deleteMany({
      where: { paymentGroup: { clientId: { in: clientIds } } },
    });
    await prisma.paymentGroup.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.clientEvent.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.receivable.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.clientReference.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.whatsAppConversation.deleteMany({ where: { id: { in: conversationIds } } });
    await prisma.whatsAppConnection.deleteMany({ where: { id: { in: [...created.connections] } } });
    await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
    await prisma.financialCategory.deleteMany({ where: { id: { in: [...created.categories] } } });
    await prisma.user.deleteMany({ where: { id: { in: [...created.users] } } });
    await prisma.plan.deleteMany({ where: { id: { in: [...created.plans] } } });
    for (const ids of Object.values(created)) ids.clear();
  });

  afterAll(async () => {
    await prisma.paymentProviderCredential.delete({ where: { id: syntheticCredentialId } });
    await prisma.$disconnect();
  });

  it.each([
    ['BR', '+55 11 99999-1234', '5511999991234', '+5511999991234'],
    ['US', '+1 (407) 639-0665', '14076390665', '+14076390665'],
    ['PT', '+351 912 345 678', '351912345678', '+351912345678'],
    ['AE', '+971 50 123 4567', '971501234567', '+971501234567'],
  ] as const)(
    'creates and reuses one authenticated %s PIX with the canonical payer phone',
    async (_country, phone, phoneNormalized, phoneE164) => {
      const fixture = await createFixture({ phone, phoneNormalized, phoneE164 });
      const provider = createProvider();
      const service = createService(provider);

      const first = await service.createReceivablePix(
        fixture.firstReceivableId,
        fixture.userId,
        { provider: 'FASTFLOW' },
        { allowInternationalManual: true },
      );
      const second = await service.createReceivablePix(
        fixture.firstReceivableId,
        fixture.userId,
        { provider: 'FASTFLOW' },
        { allowInternationalManual: true },
      );

      expect(second.id).toBe(first.id);
      expect(provider.createPix).toHaveBeenCalledTimes(1);
      const providerInput = provider.createPix.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(providerInput).toMatchObject({
        amount: new Prisma.Decimal('30.00'),
        provider: 'FASTFLOW',
      });
      expect(providerInput.clientName).toBe('Cliente PHONE GLOBAL FINANCE');
      if (_country === 'BR') {
        expect(providerInput.payerPhone).toBe(phoneNormalized);
      } else {
        expect(providerInput).not.toHaveProperty('payerPhone');
      }
      await expect(
        prisma.paymentIntent.count({ where: { receivableId: fixture.firstReceivableId } }),
      ).resolves.toBe(1);
    },
  );

  it('keeps international PIX blocked when the authenticated manual boundary is absent', async () => {
    const fixture = await createFixture({
      phone: '+1 (407) 639-0665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
    const provider = createProvider();
    const service = createService(provider);

    await expect(
      service.createReceivablePix(fixture.firstReceivableId, fixture.userId),
    ).rejects.toThrow('internacional');
    expect(provider.createPix).not.toHaveBeenCalled();
    await expect(
      prisma.paymentIntent.count({ where: { receivableId: fixture.firstReceivableId } }),
    ).resolves.toBe(0);
  });

  it('creates one grouped international PIX without duplicating receivables or intents', async () => {
    const fixture = await createFixture(
      {
        phone: '+351 912 345 678',
        phoneNormalized: '351912345678',
        phoneE164: '+351912345678',
      },
      2,
    );
    const provider = createProvider();
    const service = createService(provider);

    const intent = await service.createReceivablesPix(
      { receivableIds: fixture.receivableIds, provider: 'FASTFLOW' },
      fixture.userId,
      { allowInternationalManual: true },
    );

    expect(intent).toMatchObject({ amount: '60.00', provider: 'FASTFLOW' });
    const providerInput = provider.createPix.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(providerInput).toMatchObject({ amount: new Prisma.Decimal('60.00') });
    expect(providerInput.clientName).toBe('Cliente PHONE GLOBAL FINANCE');
    expect(providerInput).not.toHaveProperty('payerPhone');
    await expect(
      prisma.paymentGroupItem.count({
        where: { paymentGroup: { clientId: fixture.clientId } },
      }),
    ).resolves.toBe(2);
    await expect(
      prisma.paymentIntent.count({ where: { paymentGroup: { clientId: fixture.clientId } } }),
    ).resolves.toBe(1);
  });

  it('serializes concurrent international PIX creation to one provider call and one intent', async () => {
    const fixture = await createFixture({
      phone: '+971 50 123 4567',
      phoneNormalized: '971501234567',
      phoneE164: '+971501234567',
    });
    const provider = createProvider();
    const service = createService(provider);

    const [first, second] = await Promise.all([
      service.createReceivablePix(
        fixture.firstReceivableId,
        fixture.userId,
        { provider: 'FASTFLOW' },
        { allowInternationalManual: true },
      ),
      service.createReceivablePix(
        fixture.firstReceivableId,
        fixture.userId,
        { provider: 'FASTFLOW' },
        { allowInternationalManual: true },
      ),
    ]);

    expect(second.id).toBe(first.id);
    expect(provider.createPix).toHaveBeenCalledTimes(1);
    await expect(
      prisma.paymentIntent.count({ where: { receivableId: fixture.firstReceivableId } }),
    ).resolves.toBe(1);
  });

  it('persists an unknown reservation and blocks a second POST after FastDepix times out', async () => {
    const fixture = await createFixture({
      phone: '+1 (407) 639-0665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
    const provider = createProvider();
    provider.createPix.mockRejectedValueOnce(
      new ServiceUnavailableException('Tempo limite da API de pagamentos excedido.'),
    );
    const service = createService(provider);

    await expect(
      service.createReceivablePix(
        fixture.firstReceivableId,
        fixture.userId,
        { provider: 'FASTFLOW' },
        { allowInternationalManual: true },
      ),
    ).rejects.toThrow('Tempo limite');

    const restartedService = createService(provider);
    await expect(
      restartedService.createReceivablePix(
        fixture.firstReceivableId,
        fixture.userId,
        { provider: 'FASTFLOW' },
        { allowInternationalManual: true },
      ),
    ).rejects.toThrow('resultado remoto desconhecido');

    expect(provider.createPix).toHaveBeenCalledTimes(1);
    await expect(
      prisma.paymentIntent.findFirstOrThrow({
        where: { receivableId: fixture.firstReceivableId },
      }),
    ).resolves.toMatchObject({
      status: 'CREATED',
      remoteState: 'UNCERTAIN',
      provider: 'FASTFLOW',
      providerCredentialId: syntheticCredentialId,
      providerEnvironment: 'PRODUCTION',
      providerTransactionId: null,
      pixCopyPaste: null,
    });
    await expect(
      prisma.financialTransaction.count({ where: { clientId: fixture.clientId } }),
    ).resolves.toBe(0);
    await expect(
      prisma.receivable.findUniqueOrThrow({ where: { id: fixture.firstReceivableId } }),
    ).resolves.toMatchObject({ status: 'PENDENTE' });
  });

  it.each([
    ['BR', '+55 11 99999-1234', '5511999991234', '+5511999991234'],
    ['US', '+1 (407) 639-0665', '14076390665', '+14076390665'],
    ['PT', '+351 912 345 678', '351912345678', '+351912345678'],
    ['AE', '+971 50 123 4567', '971501234567', '+971501234567'],
  ] as const)(
    'creates and reuses one %s PIX through the country-neutral automated Billing boundary',
    async (_country, phone, phoneNormalized, phoneE164) => {
      const fixture = await createFixture({ phone, phoneNormalized, phoneE164 });
      const provider = createProvider();
      const service = createService(provider);

      const first = await service.createReceivablePixForAutomatedBilling(fixture.firstReceivableId);
      const second = await createService(provider).createReceivablePixForAutomatedBilling(
        fixture.firstReceivableId,
      );

      expect(first).toMatchObject({ status: 'WAITING_PAYMENT' });
      expect(second.id).toBe(first.id);
      expect(provider.createPix).toHaveBeenCalledTimes(1);
      const providerInput = provider.createPix.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(providerInput.clientName).toBe('Cliente PHONE GLOBAL FINANCE');
      if (_country === 'BR') {
        expect(providerInput.payerPhone).toBe(phoneNormalized);
      } else {
        expect(providerInput).not.toHaveProperty('payerPhone');
      }
      await expect(
        prisma.paymentIntent.count({ where: { receivableId: fixture.firstReceivableId } }),
      ).resolves.toBe(1);
    },
  );

  it('blocks automated Billing PIX when the plan is inactive without changing the receivable', async () => {
    const fixture = await createFixture({
      phone: '+351 912 345 678',
      phoneNormalized: '351912345678',
      phoneE164: '+351912345678',
    });
    await prisma.plan.updateMany({
      where: { clients: { some: { id: fixture.clientId } } },
      data: { active: false },
    });
    const provider = createProvider();

    await expect(
      createService(provider).createReceivablePixForAutomatedBilling(fixture.firstReceivableId),
    ).rejects.toThrow('Plano inativo');
    expect(provider.createPix).not.toHaveBeenCalled();
    await expect(
      prisma.paymentIntent.count({ where: { receivableId: fixture.firstReceivableId } }),
    ).resolves.toBe(0);
    await expect(
      prisma.receivable.findUniqueOrThrow({ where: { id: fixture.firstReceivableId } }),
    ).resolves.toMatchObject({ status: 'PENDENTE' });
  });

  it('serializes concurrent manual charge creation and rejects divergent replay', async () => {
    const fixture = await createFixture({
      phone: '+55 11 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
    const category = await prisma.financialCategory.create({
      data: {
        name: `CHAT PIX AVULSO ${randomUUID()}`,
        type: 'ENTRADA',
      },
    });
    created.categories.add(category.id);
    const idempotencyKey = `chat-pix-avulso-pg12-${randomUUID()}`;
    const dto = {
      amount: 47.9,
      categoryId: category.id,
      description: 'Cobranca concorrente PostgreSQL',
      dueDate: '2026-12-16',
      idempotencyKey,
      payerType: ManualChargePayerType.REGISTERED_CLIENT,
      clientId: fixture.clientId,
    };

    const [first, second] = await Promise.all([
      createService(createProvider()).createManualCharge(dto, fixture.userId),
      createService(createProvider()).createManualCharge(dto, fixture.userId),
    ]);

    expect(second.id).toBe(first.id);
    await expect(
      prisma.receivable.count({ where: { manualChargeIdempotencyKey: idempotencyKey } }),
    ).resolves.toBe(1);
    await expect(
      createService(createProvider()).createManualCharge(
        { ...dto, description: 'Payload divergente' },
        fixture.userId,
      ),
    ).rejects.toThrow('ja pertence a outra cobranca avulsa');
  });

  it('serializes conversation attempts across operators and recovers a committed charge', async () => {
    const fixture = await createFixture({
      phone: '+55 11 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
    const { conversationId } = await createConversationFixture(fixture.clientId);
    const secondUser = await prisma.user.create({
      data: {
        name: 'Second CHAT PIX operator',
        email: `chat-pix-second-${randomUUID()}@example.test`,
        passwordHash: 'not-used-by-test',
      },
    });
    created.users.add(secondUser.id);
    const category = await prisma.financialCategory.create({
      data: { name: `CHAT PIX ATTEMPT ${randomUUID()}`, type: 'ENTRADA' },
    });
    created.categories.add(category.id);
    const firstService = createService(createProvider());
    const secondService = createService(createProvider());

    const [firstAttempt, secondAttempt] = await Promise.all([
      firstService.beginManualChargeConversationAttempt({ conversationId }, fixture.userId),
      secondService.beginManualChargeConversationAttempt({ conversationId }, secondUser.id),
    ]);
    expect(secondAttempt.id).toBe(firstAttempt.id);

    const dto = {
      amount: 91.25,
      categoryId: category.id,
      description: 'Cobranca conversacional persistente',
      dueDate: '2026-12-16',
      payerType: ManualChargePayerType.REGISTERED_CLIENT,
      clientId: fixture.clientId,
    };
    const [firstCharge, replayedCharge] = await Promise.all([
      firstService.createConversationManualCharge(firstAttempt.id, dto, fixture.userId),
      secondService.createConversationManualCharge(firstAttempt.id, dto, secondUser.id),
    ]);
    expect(replayedCharge.id).toBe(firstCharge.id);

    const recovered = await createService(createProvider()).beginManualChargeConversationAttempt(
      { conversationId },
      secondUser.id,
    );
    expect(recovered).toMatchObject({ id: firstAttempt.id, status: 'CHARGE_CREATED' });
    expect(recovered.receivable?.id).toBe(firstCharge.id);
    await expect(
      firstService.createConversationManualCharge(
        firstAttempt.id,
        { ...dto, amount: 92.25 },
        fixture.userId,
      ),
    ).rejects.toThrow('outro payload');
    await expect(
      prisma.receivable.count({
        where: { manualChargeConversationAttempt: { id: firstAttempt.id } },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.manualChargeConversationAttemptEvent.count({
        where: { attemptId: firstAttempt.id, type: 'CHARGE_BOUND' },
      }),
    ).resolves.toBe(1);
    const boundEvent = await prisma.manualChargeConversationAttemptEvent.findFirstOrThrow({
      where: { attemptId: firstAttempt.id, type: 'CHARGE_BOUND' },
      select: { id: true },
    });
    await expect(
      prisma.$executeRaw`UPDATE "manual_charge_conversation_attempt_events" SET "metadata" = '{}'::jsonb WHERE "id" = ${boundEvent.id}::uuid`,
    ).rejects.toThrow('append-only');
    await expect(
      prisma.$executeRaw`DELETE FROM "manual_charge_conversation_attempt_events" WHERE "id" = ${boundEvent.id}::uuid`,
    ).rejects.toThrow('append-only');

    const authorizations = await Promise.allSettled([
      firstService.authorizeNextManualChargeConversationAttempt(
        firstAttempt.id,
        { confirmed: true, justification: 'Primeira cobranca concluida; nova venda distinta.' },
        fixture.userId,
      ),
      secondService.authorizeNextManualChargeConversationAttempt(
        firstAttempt.id,
        { confirmed: true, justification: 'Concorrencia controlada entre operadores.' },
        secondUser.id,
      ),
    ]);
    expect(authorizations.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(authorizations.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const authorized = authorizations.find((result) => result.status === 'fulfilled');
    if (!authorized || authorized.status !== 'fulfilled') {
      throw new Error('Expected one authorized successor attempt.');
    }
    await expect(
      firstService.createConversationManualCharge(authorized.value.id, dto, fixture.userId),
    ).rejects.toThrow('equivalente');
    await prisma.manualChargeConversationAttemptEvent.create({
      data: {
        attemptId: authorized.value.id,
        actorUserId: fixture.userId,
        type: 'ATTEMPT_RECOVERED',
        metadata: {
          action: 'IDENTICAL_CHARGE_AUTHORIZED',
          predecessorFingerprint: (
            await prisma.manualChargeConversationAttempt.findUniqueOrThrow({
              where: { id: firstAttempt.id },
              select: { payloadFingerprint: true },
            })
          ).payloadFingerprint,
          authorizationExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        },
      },
    });
    await expect(
      firstService.createConversationManualCharge(authorized.value.id, dto, fixture.userId),
    ).rejects.toThrow('Confirme explicitamente');

    const identicalAuthorizations = await Promise.allSettled([
      firstService.authorizeIdenticalManualChargeConversationAttempt(
        authorized.value.id,
        { confirmed: true, justification: 'Venda posterior identica e comprovadamente legitima.' },
        fixture.userId,
      ),
      secondService.authorizeIdenticalManualChargeConversationAttempt(
        authorized.value.id,
        { confirmed: true, justification: 'Autorizacao concorrente por outro operador.' },
        secondUser.id,
      ),
    ]);
    expect(identicalAuthorizations.filter((result) => result.status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(identicalAuthorizations.filter((result) => result.status === 'rejected')).toHaveLength(
      1,
    );
    const firstOperatorWon = identicalAuthorizations[0]?.status === 'fulfilled';
    const authorizedService = firstOperatorWon ? firstService : secondService;
    const authorizedOperatorId = firstOperatorWon ? fixture.userId : secondUser.id;
    await expect(
      authorizedService.authorizeIdenticalManualChargeConversationAttempt(
        authorized.value.id,
        { confirmed: true, justification: 'Replay idempotente da mesma autorizacao.' },
        authorizedOperatorId,
      ),
    ).resolves.toMatchObject({ authorized: true });
    const [identical, identicalReplay] = await Promise.all([
      authorizedService.createConversationManualCharge(
        authorized.value.id,
        dto,
        authorizedOperatorId,
      ),
      createService(createProvider()).createConversationManualCharge(
        authorized.value.id,
        dto,
        authorizedOperatorId,
      ),
    ]);
    expect(identicalReplay.id).toBe(identical.id);
    expect(identical.id).not.toBe(firstCharge.id);
    await expect(
      authorizedService.authorizeIdenticalManualChargeConversationAttempt(
        authorized.value.id,
        { confirmed: true, justification: 'Replay depois do consumo deve falhar.' },
        authorizedOperatorId,
      ),
    ).rejects.toThrow('nao aceita');
    const distinctAttempt = await firstService.authorizeNextManualChargeConversationAttempt(
      authorized.value.id,
      { confirmed: true, justification: 'Terceira venda financeiramente distinta.' },
      fixture.userId,
    );
    const distinct = await firstService.createConversationManualCharge(
      distinctAttempt.id,
      { ...dto, description: 'Terceira venda comprovadamente distinta' },
      fixture.userId,
    );
    expect(distinct.id).not.toBe(firstCharge.id);
    await expect(
      prisma.manualChargeConversationAttempt.count({
        where: { conversationId, status: { in: ['DRAFT', 'CHARGE_CREATED'] } },
      }),
    ).resolves.toBe(1);
  });

  it('anonymizes a deleted actor without weakening append-only audit or orphaning a charge', async () => {
    const fixture = await createFixture({
      phone: '+55 11 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
    const { conversationId } = await createConversationFixture(fixture.clientId);
    const category = await prisma.financialCategory.create({
      data: { name: `CHAT PIX FK ${randomUUID()}`, type: 'ENTRADA' },
    });
    created.categories.add(category.id);
    const service = createService(createProvider());
    const attempt = await service.beginManualChargeConversationAttempt(
      { conversationId },
      fixture.userId,
    );
    const charge = await service.createConversationManualCharge(
      attempt.id,
      {
        amount: 27.9,
        categoryId: category.id,
        description: 'Cobranca protegida por FKs coerentes',
        dueDate: '2026-12-16',
        payerType: ManualChargePayerType.REGISTERED_CLIENT,
        clientId: fixture.clientId,
      },
      fixture.userId,
    );

    await prisma.user.delete({ where: { id: fixture.userId } });
    await expect(
      prisma.manualChargeConversationAttempt.findUniqueOrThrow({ where: { id: attempt.id } }),
    ).resolves.toMatchObject({ operatorUserId: null, receivableId: charge.id });
    expect(
      await prisma.manualChargeConversationAttemptEvent.count({
        where: { attemptId: attempt.id, actorUserId: null },
      }),
    ).toBeGreaterThanOrEqual(2);

    const event = await prisma.manualChargeConversationAttemptEvent.findFirstOrThrow({
      where: { attemptId: attempt.id },
      select: { id: true },
    });
    await expect(
      prisma.$executeRaw`UPDATE "manual_charge_conversation_attempt_events" SET "metadata" = '{}'::jsonb WHERE "id" = ${event.id}::uuid`,
    ).rejects.toThrow('append-only');
    await expect(prisma.receivable.delete({ where: { id: charge.id } })).rejects.toThrow();
    await expect(
      prisma.manualChargeConversationAttempt.delete({ where: { id: attempt.id } }),
    ).rejects.toThrow();
  });

  it('discards only a pristine draft and serializes discard against charge creation', async () => {
    const fixture = await createFixture({
      phone: '+55 11 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
    const { conversationId } = await createConversationFixture(fixture.clientId);
    const category = await prisma.financialCategory.create({
      data: { name: `CHAT PIX DISCARD ${randomUUID()}`, type: 'ENTRADA' },
    });
    created.categories.add(category.id);
    const firstService = createService(createProvider());
    const secondService = createService(createProvider());
    const draft = await firstService.beginManualChargeConversationAttempt(
      { conversationId },
      fixture.userId,
    );
    const dto = {
      amount: 44.7,
      categoryId: category.id,
      description: 'Corrida descarte e criacao',
      dueDate: '2026-12-16',
      payerType: ManualChargePayerType.REGISTERED_CLIENT,
      clientId: fixture.clientId,
    };
    const race = await Promise.allSettled([
      firstService.discardManualChargeConversationDraft(
        draft.id,
        { confirmed: true, justification: 'Rascunho vazio descartado conscientemente.' },
        fixture.userId,
      ),
      secondService.createConversationManualCharge(draft.id, dto, fixture.userId),
    ]);
    expect(race.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(race.filter((result) => result.status === 'rejected')).toHaveLength(1);
    await expect(
      prisma.manualChargeConversationAttempt.count({
        where: { conversationId, status: { in: ['DRAFT', 'CHARGE_CREATED'] } },
      }),
    ).resolves.toBe(1);
    await expect(
      createService(createProvider()).beginManualChargeConversationAttempt(
        { conversationId },
        fixture.userId,
      ),
    ).resolves.toMatchObject({ conversationId });
  });

  it('keeps PIX generation and FIX4 remote uncertainty blocking a next attempt', async () => {
    const fixture = await createFixture({
      phone: '+55 11 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
    const { connectionId, conversationId } = await createConversationFixture(fixture.clientId);
    const category = await prisma.financialCategory.create({
      data: { name: `CHAT PIX BLOCKER ${randomUUID()}`, type: 'ENTRADA' },
    });
    created.categories.add(category.id);
    const service = createService(createProvider());
    const attempt = await service.beginManualChargeConversationAttempt(
      { conversationId },
      fixture.userId,
    );
    const charge = await service.createConversationManualCharge(
      attempt.id,
      {
        amount: 38.4,
        categoryId: category.id,
        description: 'Cobranca com resultado incerto',
        dueDate: '2026-12-16',
        payerType: ManualChargePayerType.REGISTERED_CLIENT,
        clientId: fixture.clientId,
      },
      fixture.userId,
    );
    const intent = await prisma.paymentIntent.create({
      data: {
        receivableId: charge.id,
        provider: 'FASTFLOW',
        status: 'CREATED',
        amount: new Prisma.Decimal('38.40'),
      },
    });
    await expect(
      service.authorizeNextManualChargeConversationAttempt(
        attempt.id,
        { confirmed: true, justification: 'Tentativa indevida durante PIX incerto.' },
        fixture.userId,
      ),
    ).rejects.toThrow('resultado incerto');
    await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'WAITING_PAYMENT', pixCopyPaste: 'PIX-SAFE' },
    });
    await prisma.messageDispatch.create({
      data: {
        clientId: fixture.clientId,
        receivableId: charge.id,
        whatsAppConnectionId: connectionId,
        phone: '5511999991234',
        body: 'PIX',
        origin: 'MANUAL',
        status: 'FAILED',
        requestId: `chat-pix-unknown-${randomUUID()}`,
        errorCode: 'CHAT_PIX_REMOTE_OUTCOME_UNKNOWN',
        errorMessage: 'resultado remoto desconhecido',
      },
    });
    await expect(
      createService(createProvider()).authorizeNextManualChargeConversationAttempt(
        attempt.id,
        { confirmed: true, justification: 'Tentativa indevida durante envio incerto.' },
        fixture.userId,
      ),
    ).rejects.toThrow('resultado incerto');
    await expect(
      prisma.manualChargeConversationAttemptEvent.count({
        where: { attemptId: attempt.id, type: 'NEXT_ATTEMPT_BLOCKED' },
      }),
    ).resolves.toBe(2);
  });

  it('revalidates PIX and FIX4 uncertainty when an identical authorization is consumed', async () => {
    const fixture = await createFixture({
      phone: '+55 11 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
    const { connectionId, conversationId } = await createConversationFixture(fixture.clientId);
    const category = await prisma.financialCategory.create({
      data: { name: `CHAT PIX CONSUMPTION ${randomUUID()}`, type: 'ENTRADA' },
    });
    created.categories.add(category.id);
    const service = createService(createProvider());
    const dto = {
      amount: 63.8,
      categoryId: category.id,
      description: 'Venda identica com revalidacao temporal',
      dueDate: '2026-12-16',
      payerType: ManualChargePayerType.REGISTERED_CLIENT,
      clientId: fixture.clientId,
    };
    const predecessor = await service.beginManualChargeConversationAttempt(
      { conversationId },
      fixture.userId,
    );
    const firstCharge = await service.createConversationManualCharge(
      predecessor.id,
      dto,
      fixture.userId,
    );
    const successor = await service.authorizeNextManualChargeConversationAttempt(
      predecessor.id,
      { confirmed: true, justification: 'Venda posterior identica.' },
      fixture.userId,
    );
    await service.authorizeIdenticalManualChargeConversationAttempt(
      successor.id,
      { confirmed: true, justification: 'Venda identica confirmada antes do PIX.' },
      fixture.userId,
    );

    const intent = await prisma.paymentIntent.create({
      data: {
        receivableId: firstCharge.id,
        provider: 'FASTFLOW',
        status: 'CREATED',
        amount: new Prisma.Decimal('63.80'),
      },
    });
    await expect(
      createService(createProvider()).createConversationManualCharge(
        successor.id,
        dto,
        fixture.userId,
      ),
    ).rejects.toThrow('passou a ter resultado incerto');
    await expect(
      createService(createProvider()).createConversationManualCharge(
        successor.id,
        { ...dto, description: 'Venda distinta tambem bloqueada durante PIX incerto' },
        fixture.userId,
      ),
    ).rejects.toThrow('passou a ter resultado incerto');

    await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'WAITING_PAYMENT', pixCopyPaste: 'PIX-REVALIDATED' },
    });
    const dispatch = await prisma.messageDispatch.create({
      data: {
        clientId: fixture.clientId,
        receivableId: firstCharge.id,
        whatsAppConnectionId: connectionId,
        phone: '5511999991234',
        body: 'PIX',
        origin: 'MANUAL',
        status: 'FAILED',
        requestId: `chat-pix-temporal-${randomUUID()}`,
        errorCode: 'CHAT_PIX_REMOTE_OUTCOME_UNKNOWN',
        errorMessage: 'resultado remoto desconhecido depois da autorizacao',
      },
    });
    await expect(
      createService(createProvider()).createConversationManualCharge(
        successor.id,
        dto,
        fixture.userId,
      ),
    ).rejects.toThrow('passou a ter resultado incerto');

    await prisma.messageDispatch.update({
      where: { id: dispatch.id },
      data: {
        status: 'CANCELED',
        errorCode: 'CHAT_PIX_RESOLVED_NOT_SENT',
        errorMessage: 'nao envio comprovado',
      },
    });
    await expect(
      createService(createProvider()).createConversationManualCharge(
        successor.id,
        dto,
        fixture.userId,
      ),
    ).resolves.toMatchObject({ description: dto.description });
  });

  it('serializes final consumption behind a concurrent FIX4 reservation lock', async () => {
    const fixture = await createFixture({
      phone: '+55 11 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
    const { connectionId, conversationId } = await createConversationFixture(fixture.clientId);
    const category = await prisma.financialCategory.create({
      data: { name: `CHAT PIX LOCK ${randomUUID()}`, type: 'ENTRADA' },
    });
    created.categories.add(category.id);
    const service = createService(createProvider());
    const dto = {
      amount: 28.6,
      categoryId: category.id,
      description: 'Venda identica serializada com FIX4',
      dueDate: '2026-12-16',
      payerType: ManualChargePayerType.REGISTERED_CLIENT,
      clientId: fixture.clientId,
    };
    const predecessor = await service.beginManualChargeConversationAttempt(
      { conversationId },
      fixture.userId,
    );
    const firstCharge = await service.createConversationManualCharge(
      predecessor.id,
      dto,
      fixture.userId,
    );
    const successor = await service.authorizeNextManualChargeConversationAttempt(
      predecessor.id,
      { confirmed: true, justification: 'Nova venda identica concorrente.' },
      fixture.userId,
    );
    await service.authorizeIdenticalManualChargeConversationAttempt(
      successor.id,
      { confirmed: true, justification: 'Autorizacao anterior a reserva concorrente.' },
      fixture.userId,
    );

    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    let releaseReservation!: () => void;
    const reservationMayCommit = new Promise<void>((resolve) => {
      releaseReservation = resolve;
    });
    const reservation = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pix:receivable:${firstCharge.id}`}, 0))`;
      signalLocked();
      await reservationMayCommit;
      return tx.messageDispatch.create({
        data: {
          clientId: fixture.clientId,
          receivableId: firstCharge.id,
          whatsAppConnectionId: connectionId,
          phone: '5511999991234',
          body: 'PIX',
          origin: 'MANUAL',
          status: 'PENDING',
          requestId: `chat-pix-race-${randomUUID()}`,
          errorCode: 'CHAT_PIX_PRE_PROVIDER_RESERVED',
        },
      });
    });
    await locked;
    let consumptionSettled = false;
    const consumption = createService(createProvider())
      .createConversationManualCharge(successor.id, dto, fixture.userId)
      .finally(() => {
        consumptionSettled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(consumptionSettled).toBe(false);
    releaseReservation();
    await reservation;
    await expect(consumption).rejects.toThrow('passou a ter resultado incerto');
  });

  it('serializes successor consumption behind grouped PIX and detects grouped dispatch blockers', async () => {
    const fixture = await createFixture({
      phone: '+55 11 99999-1234',
      phoneNormalized: '5511999991234',
      phoneE164: '+5511999991234',
    });
    const { connectionId, conversationId } = await createConversationFixture(fixture.clientId);
    const category = await prisma.financialCategory.create({
      data: { name: `CHAT PIX GROUP LOCK ${randomUUID()}`, type: 'ENTRADA' },
    });
    created.categories.add(category.id);
    const dto = {
      amount: 31.7,
      categoryId: category.id,
      description: 'Venda identica serializada com grupo',
      dueDate: '2026-12-16',
      payerType: ManualChargePayerType.REGISTERED_CLIENT,
      clientId: fixture.clientId,
    };
    const service = createService(createProvider());
    const predecessor = await service.beginManualChargeConversationAttempt(
      { conversationId },
      fixture.userId,
    );
    const firstCharge = await service.createConversationManualCharge(
      predecessor.id,
      dto,
      fixture.userId,
    );
    const successor = await service.authorizeNextManualChargeConversationAttempt(
      predecessor.id,
      { confirmed: true, justification: 'Nova venda identica apos grupo.' },
      fixture.userId,
    );
    await service.authorizeIdenticalManualChargeConversationAttempt(
      successor.id,
      { confirmed: true, justification: 'Autorizacao anterior ao grupo concorrente.' },
      fixture.userId,
    );

    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    let releaseReservation!: () => void;
    const reservationMayCommit = new Promise<void>((resolve) => {
      releaseReservation = resolve;
    });
    const reservation = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pix:receivable:${firstCharge.id}`}, 0))`;
      signalLocked();
      await reservationMayCommit;
      const group = await tx.paymentGroup.create({
        data: {
          clientId: fixture.clientId,
          status: 'CREATED',
          totalAmount: new Prisma.Decimal('31.70'),
          createdByUserId: fixture.userId,
          items: {
            create: {
              receivableId: firstCharge.id,
              amount: new Prisma.Decimal('31.70'),
            },
          },
        },
      });
      const intent = await tx.paymentIntent.create({
        data: {
          paymentGroupId: group.id,
          provider: 'FASTFLOW',
          status: 'CREATED',
          amount: new Prisma.Decimal('31.70'),
        },
      });
      return { group, intent };
    });
    await locked;
    let consumptionSettled = false;
    const consumption = createService(createProvider())
      .createConversationManualCharge(successor.id, dto, fixture.userId)
      .finally(() => {
        consumptionSettled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(consumptionSettled).toBe(false);
    releaseReservation();
    const { intent } = await reservation;
    await expect(consumption).rejects.toThrow('passou a ter resultado incerto');

    await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'CANCELED' },
    });
    const reference = await prisma.clientReference.findFirstOrThrow({
      where: { clientId: fixture.clientId },
    });
    await prisma.messageDispatch.create({
      data: {
        clientId: fixture.clientId,
        whatsAppConnectionId: connectionId,
        phone: '5511999991234',
        body: 'PIX agrupado',
        origin: 'MANUAL',
        status: 'PENDING',
        requestId: `chat-pix-grouped-${randomUUID()}`,
        errorCode: 'CHAT_PIX_PRE_PROVIDER_RESERVED',
        items: {
          create: {
            receivableId: firstCharge.id,
            clientReferenceId: reference.id,
            amount: new Prisma.Decimal('31.70'),
            dueDate: new Date('2026-12-16T00:00:00.000Z'),
            referenceSnapshot: reference.reference,
            statusSnapshot: 'PENDENTE',
          },
        },
      },
    });
    await expect(
      createService(createProvider()).createConversationManualCharge(
        successor.id,
        dto,
        fixture.userId,
      ),
    ).rejects.toThrow('passou a ter resultado incerto');
  });

  it('serializes overlapping grouped PIX creation across service instances', async () => {
    const fixture = await createFixture(
      {
        phone: '+55 11 99999-1234',
        phoneNormalized: '5511999991234',
        phoneE164: '+5511999991234',
      },
      3,
    );
    const firstSelection = [fixture.receivableIds[0]!, fixture.receivableIds[1]!];
    const secondSelection = [fixture.receivableIds[1]!, fixture.receivableIds[2]!];
    const provider = createProvider();

    const results = await Promise.allSettled([
      createService(provider).createReceivablesPix(
        { receivableIds: firstSelection, provider: 'FASTFLOW' },
        fixture.userId,
      ),
      createService(provider).createReceivablesPix(
        { receivableIds: secondSelection, provider: 'FASTFLOW' },
        fixture.userId,
      ),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected).toBeDefined();
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
    expect((rejected?.reason as ConflictException).getResponse()).toMatchObject({
      message: 'Ja existe um PIX ativo para uma das contas selecionadas.',
    });
    await expect(
      prisma.paymentIntent.count({
        where: { paymentGroup: { clientId: fixture.clientId } },
      }),
    ).resolves.toBe(1);
  });

  it('reuses the exact active grouped PIX for automated Billing', async () => {
    const fixture = await createFixture(
      {
        phone: '+971 50 123 4567',
        phoneNormalized: '971501234567',
        phoneE164: '+971501234567',
      },
      2,
    );
    const provider = createProvider();
    const first = await createService(provider).createReceivablesPixForAutomatedBilling(
      fixture.receivableIds,
    );
    const second = await createService(provider).createReceivablesPixForAutomatedBilling(
      [...fixture.receivableIds].reverse(),
    );

    expect(second.id).toBe(first.id);
    expect(provider.createPix).toHaveBeenCalledTimes(1);
    await expect(
      prisma.paymentIntent.count({ where: { paymentGroup: { clientId: fixture.clientId } } }),
    ).resolves.toBe(1);
  });

  it('persists an unknown grouped reservation and blocks a second grouped POST', async () => {
    const fixture = await createFixture(
      {
        phone: '+351 912 345 678',
        phoneNormalized: '351912345678',
        phoneE164: '+351912345678',
      },
      2,
    );
    const provider = createProvider();
    provider.createPix.mockRejectedValueOnce(
      new ServiceUnavailableException('Tempo limite da API de pagamentos excedido.'),
    );
    const service = createService(provider);
    const input = { receivableIds: fixture.receivableIds, provider: 'FASTFLOW' as const };
    const authorization = { allowInternationalManual: true };

    await expect(
      service.createReceivablesPix(input, fixture.userId, authorization),
    ).rejects.toThrow('Tempo limite');
    await expect(
      createService(provider).createReceivablesPix(input, fixture.userId, authorization),
    ).rejects.toThrow('PIX ativo');

    expect(provider.createPix).toHaveBeenCalledTimes(1);
    await expect(
      prisma.paymentIntent.findFirstOrThrow({
        where: { paymentGroup: { clientId: fixture.clientId } },
      }),
    ).resolves.toMatchObject({
      status: 'CREATED',
      remoteState: 'UNCERTAIN',
      provider: 'FASTFLOW',
      providerCredentialId: syntheticCredentialId,
      providerTransactionId: null,
      pixCopyPaste: null,
    });
    await expect(
      prisma.paymentGroup.findFirstOrThrow({ where: { clientId: fixture.clientId } }),
    ).resolves.toMatchObject({ status: 'CREATED' });
  });

  function createProvider() {
    return {
      createPix: vi.fn((input: { amount: Prisma.Decimal; expiresAt: Date }) =>
        Promise.resolve({
          provider: 'FASTFLOW' as const,
          providerTransactionId: randomUUID(),
          externalStatus: 'pending',
          externalDepixId: null,
          blockchainTxId: null,
          status: 'WAITING_PAYMENT' as const,
          amount: input.amount,
          pixCopyPaste: `PIX-${randomUUID()}`,
          qrCodeData: null,
          expiresAt: input.expiresAt,
        }),
      ),
      getPixStatus: vi.fn(),
    };
  }

  function createService(provider: ReturnType<typeof createProvider>) {
    return new FinanceService(
      prisma as never,
      provider,
      {
        ensureEligiblePixCreationProvider: vi.fn().mockResolvedValue(undefined),
        resolvePixCreationAccess: vi.fn(
          (requestedProvider?: 'FASTFLOW' | 'FASTPAY' | 'FASTPIX' | 'MERCADO_PAGO') =>
            Promise.resolve({
              provider: requestedProvider ?? 'FASTFLOW',
              token: 'synthetic-token-never-sent-to-network',
              credentialId: syntheticCredentialId,
              environment: 'PRODUCTION',
              credentialFingerprint: 'sha256:synthetic-credential',
              accountIdHash: null,
              proofExpiresAt: null,
            }),
        ),
      } as never,
      { get: vi.fn().mockReturnValue(undefined) } as never,
    );
  }

  async function createFixture(
    phone: { phone: string; phoneNormalized: string; phoneE164: string },
    receivableCount = 1,
  ) {
    const suffix = randomUUID();
    const user = await prisma.user.create({
      data: {
        name: 'PHONE GLOBAL FINANCE actor',
        email: `phone-global-finance-${suffix}@example.test`,
        passwordHash: 'not-used-by-test',
      },
    });
    created.users.add(user.id);
    const plan = await prisma.plan.create({
      data: {
        name: `PHONE GLOBAL FINANCE ${suffix}`,
        durationMonths: 1,
        defaultValue: new Prisma.Decimal(30),
      },
    });
    created.plans.add(plan.id);
    const client = await prisma.client.create({
      data: {
        name: 'Cliente PHONE GLOBAL FINANCE',
        ...phone,
        reference: `PHONE-GLOBAL-FINANCE-${suffix}`,
        planId: plan.id,
        recurringValue: new Prisma.Decimal(30),
        dueDate: new Date('2026-11-23T00:00:00.000Z'),
        billingAnchorDay: 23,
        billingNoticeDays: 3,
      },
    });
    created.clients.add(client.id);

    const receivableIds: string[] = [];
    for (let index = 0; index < receivableCount; index += 1) {
      const reference = await prisma.clientReference.create({
        data: {
          clientId: client.id,
          reference: `PHONE-GLOBAL-FINANCE-${suffix}-${index}`,
          planId: plan.id,
          recurringValue: new Prisma.Decimal(30),
          dueDate: new Date(Date.UTC(2026, 10, 23 + index)),
          billingAnchorDay: 23 + index,
          billingNoticeDays: 3,
        },
      });
      const receivable = await prisma.receivable.create({
        data: {
          clientId: client.id,
          clientReferenceId: reference.id,
          purpose: 'RENEWAL',
          description: `Renovacao ${index + 1}`,
          amount: new Prisma.Decimal(30),
          dueDate: reference.dueDate,
          status: 'PENDENTE',
        },
      });
      receivableIds.push(receivable.id);
    }

    const firstReceivableId = receivableIds[0];
    if (!firstReceivableId) {
      throw new Error('The finance fixture must create at least one receivable.');
    }

    return { userId: user.id, clientId: client.id, receivableIds, firstReceivableId };
  }

  async function createConversationFixture(clientId: string) {
    const connection = await prisma.whatsAppConnection.create({
      data: {
        name: `CHAT PIX ATTEMPT ${randomUUID()}`,
        providerTokenEncrypted: 'not-used-by-test',
        status: 'CONNECTED',
        connected: true,
        loggedIn: true,
      },
    });
    created.connections.add(connection.id);
    const conversation = await prisma.whatsAppConversation.create({
      data: {
        whatsAppConnectionId: connection.id,
        clientId,
        phone: '+55 11 99999-1234',
        phoneNormalized: '5511999991234',
        phoneE164: '+5511999991234',
      },
    });
    created.conversations.add(conversation.id);
    return { connectionId: connection.id, conversationId: conversation.id };
  }
});
