import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const runDatabaseTests = process.env.RUN_DATABASE_TESTS === '1';

describe.skipIf(!runDatabaseTests)('international WhatsApp identity persistence', () => {
  const prisma = new PrismaClient();
  const createdConnectionIds = new Set<string>();
  const createdConversationIds = new Set<string>();

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterEach(async () => {
    await prisma.whatsAppMessage.deleteMany({
      where: { conversationId: { in: [...createdConversationIds] } },
    });
    await prisma.messageDispatch.deleteMany({
      where: { whatsAppConnectionId: { in: [...createdConnectionIds] } },
    });
    await prisma.whatsAppConversation.deleteMany({
      where: { id: { in: [...createdConversationIds] } },
    });
    await prisma.whatsAppConnection.deleteMany({
      where: { id: { in: [...createdConnectionIds] } },
    });
    createdConversationIds.clear();
    createdConnectionIds.clear();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('serializes equivalent explicit PIX reservations with the PostgreSQL advisory lock', async () => {
    const scope = `chat-pix:${randomUUID()}:${randomUUID()}:`;
    let releaseFirst!: () => void;
    let notifyFirstLocked!: () => void;
    let notifySecondStarted!: () => void;
    let secondAcquired = false;
    const firstLocked = new Promise<void>((resolve) => {
      notifyFirstLocked = resolve;
    });
    const secondStarted = new Promise<void>((resolve) => {
      notifySecondStarted = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
      notifyFirstLocked();
      await release;
    });
    await firstLocked;

    const second = prisma.$transaction(async (tx) => {
      notifySecondStarted();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
      secondAcquired = true;
    });
    await secondStarted;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(secondAcquired).toBe(false);

    releaseFirst();
    await Promise.all([first, second]);
    expect(secondAcquired).toBe(true);
  });

  it('serializes uncertain PIX resolution so only one operator can transition the dispatch', async () => {
    const connection = await createConnection();
    const conversationId = randomUUID();
    const paymentIntentId = randomUUID();
    const scope = `chat-pix:${conversationId}:${paymentIntentId}:`;
    const uncertain = await prisma.messageDispatch.create({
      data: {
        whatsAppConnectionId: connection.id,
        phone: '5511988887777',
        body: 'PIX simulado sem provider',
        origin: 'MANUAL',
        status: 'FAILED',
        requestId: `${scope}${randomUUID()}`,
        errorCode: 'CHAT_PIX_REMOTE_OUTCOME_UNKNOWN',
        errorMessage: 'Resultado remoto incerto',
      },
    });
    let eligibleTransitions = 0;

    await Promise.all([
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
        const current = await tx.messageDispatch.findUniqueOrThrow({ where: { id: uncertain.id } });
        if (
          current.status === 'FAILED' &&
          current.errorCode === 'CHAT_PIX_REMOTE_OUTCOME_UNKNOWN'
        ) {
          eligibleTransitions += 1;
          await tx.messageDispatch.update({
            where: { id: uncertain.id },
            data: {
              status: 'CANCELED',
              errorCode: 'CHAT_PIX_RESOLVED_NOT_SENT',
              errorMessage: 'Nao enviado comprovado em teste isolado',
            },
          });
        }
      }),
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
        const current = await tx.messageDispatch.findUniqueOrThrow({ where: { id: uncertain.id } });
        if (
          current.status === 'FAILED' &&
          current.errorCode === 'CHAT_PIX_REMOTE_OUTCOME_UNKNOWN'
        ) {
          eligibleTransitions += 1;
          await tx.messageDispatch.update({
            where: { id: uncertain.id },
            data: {
              status: 'IGNORED',
              errorCode: 'CHAT_PIX_RESOLVED_CONFIRMED_SENT',
              errorMessage: 'Enviado comprovado em teste isolado',
            },
          });
        }
      }),
    ]);

    expect(eligibleTransitions).toBe(1);
    const resolved = await prisma.messageDispatch.findUniqueOrThrow({
      where: { id: uncertain.id },
    });
    expect(['CANCELED', 'IGNORED']).toContain(resolved.status);
  });

  it('keeps an expired attempt blocked while active and rejects a late finalization after resolution', async () => {
    const connection = await createConnection();
    const conversationId = randomUUID();
    const paymentIntentId = randomUUID();
    const scope = `chat-pix:${conversationId}:${paymentIntentId}:`;
    const attemptId = randomUUID();
    const attemptCode = `CHAT_PIX_PROVIDER_ATTEMPT_ACTIVE:${attemptId}`;
    const active = await prisma.messageDispatch.create({
      data: {
        whatsAppConnectionId: connection.id,
        phone: '5511988887777',
        body: 'PIX simulado sem provider',
        origin: 'MANUAL',
        status: 'PROCESSING',
        requestId: `${scope}${randomUUID()}`,
        errorCode: attemptCode,
        errorMessage: JSON.stringify({
          attemptId,
          leaseExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      },
    });
    let releaseProvider!: () => void;
    let providerLocked!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      providerLocked = resolve;
    });

    const providerAttempt = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
      providerLocked();
      await release;
      const finalized = await tx.messageDispatch.updateMany({
        where: { id: active.id, status: 'PROCESSING', errorCode: attemptCode },
        data: { status: 'SENT', providerMessageId: 'provider-proof', sentAt: new Date() },
      });
      expect(finalized.count).toBe(1);
    });
    await locked;

    const [activity] = await prisma.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${scope}, 0)) AS acquired
    `;
    expect(activity?.acquired).toBe(false);
    expect(
      (await prisma.messageDispatch.findUniqueOrThrow({ where: { id: active.id } })).status,
    ).toBe('PROCESSING');
    releaseProvider();
    await providerAttempt;

    const orphanAttemptId = randomUUID();
    const orphanCode = `CHAT_PIX_PROVIDER_ATTEMPT_ACTIVE:${orphanAttemptId}`;
    const orphan = await prisma.messageDispatch.create({
      data: {
        whatsAppConnectionId: connection.id,
        phone: '5511988887777',
        body: 'PIX orfao simulado sem provider',
        origin: 'MANUAL',
        status: 'PROCESSING',
        requestId: `${scope}${randomUUID()}`,
        errorCode: orphanCode,
      },
    });
    await prisma.$transaction(async (tx) => {
      const [orphanLock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${scope}, 0)) AS acquired
      `;
      expect(orphanLock?.acquired).toBe(true);
      await tx.messageDispatch.update({
        where: { id: orphan.id },
        data: { status: 'CANCELED', errorCode: 'CHAT_PIX_RESOLVED_NOT_SENT' },
      });
    });
    const lateFinalization = await prisma.messageDispatch.updateMany({
      where: { id: orphan.id, status: 'PROCESSING', errorCode: orphanCode },
      data: { status: 'SENT', providerMessageId: 'late-provider-proof', sentAt: new Date() },
    });
    expect(lateFinalization.count).toBe(0);
    expect(
      (await prisma.messageDispatch.findUniqueOrThrow({ where: { id: orphan.id } })).status,
    ).toBe('CANCELED');
  });

  it('allows one canonical conversation per connection under concurrent creation', async () => {
    const connection = await createConnection();
    const phoneE164 = '+14076390665';
    const attempts = await Promise.allSettled([
      createConversation(connection.id, {
        phone: '+1 (407) 639-0665',
        phoneNormalized: '14076390665',
        phoneE164,
      }),
      createConversation(connection.id, {
        phone: '+1 407 639 0665',
        phoneNormalized: '14076390665-alternate',
        phoneE164,
      }),
    ]);

    const fulfilled = attempts.filter(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof createConversation>>> =>
        result.status === 'fulfilled',
    );
    const rejected = attempts.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: 'P2002' });
    expect(
      await prisma.whatsAppConversation.count({
        where: { whatsAppConnectionId: connection.id, phoneE164 },
      }),
    ).toBe(1);
  });

  it('keeps international identities isolated by country and connection without merging', async () => {
    const firstConnection = await createConnection();
    const secondConnection = await createConnection();
    const us = await createConversation(firstConnection.id, {
      phone: '+1 (407) 639-0665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
    const portugal = await createConversation(firstConnection.id, {
      phone: '+351 912 345 678',
      phoneNormalized: '351912345678',
      phoneE164: '+351912345678',
    });
    const sameUsOnAnotherConnection = await createConversation(secondConnection.id, {
      phone: '+1 (407) 639-0665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });

    expect(new Set([us.id, portugal.id, sameUsOnAnotherConnection.id]).size).toBe(3);
    expect(
      await prisma.whatsAppConversation.count({
        where: { id: { in: [us.id, portugal.id, sameUsOnAnotherConnection.id] } },
      }),
    ).toBe(3);
  });

  it('rolls back an inbound message and conversation mutation as one unit', async () => {
    const connection = await createConnection();
    const conversation = await createConversation(connection.id, {
      phone: '+44 7911 123456',
      phoneNormalized: '447911123456',
      phoneE164: '+447911123456',
      lastMessagePreview: 'Estado anterior',
      unreadCount: 2,
    });
    const providerMessageId = unique('phone-whatsapp-rollback-message');

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.whatsAppMessage.create({
          data: {
            conversationId: conversation.id,
            whatsAppConnectionId: connection.id,
            providerMessageId,
            direction: 'INBOUND',
            type: 'TEXT',
            text: 'Nao persistir',
            status: 'DELIVERED',
            isFromMe: false,
          },
        });
        await tx.whatsAppConversation.update({
          where: { id: conversation.id },
          data: {
            lastMessagePreview: 'Nao persistir',
            unreadCount: { increment: 1 },
          },
        });
        throw new Error('forced WhatsApp rollback');
      }),
    ).rejects.toThrow('forced WhatsApp rollback');

    await expect(
      prisma.whatsAppMessage.count({
        where: { whatsAppConnectionId: connection.id, providerMessageId },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.whatsAppConversation.findUniqueOrThrow({ where: { id: conversation.id } }),
    ).resolves.toMatchObject({ lastMessagePreview: 'Estado anterior', unreadCount: 2 });
  });

  it('persists one idempotent manual international PENDING without changing the recipient', async () => {
    const connection = await createConnection();
    const conversation = await createConversation(connection.id, {
      phone: '+14076390665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
    const requestId = unique('PHONE-OUTBOUND-TEXT1-REQUEST');
    const data = {
      conversationId: conversation.id,
      whatsAppConnectionId: connection.id,
      provider: 'KIRAGO' as const,
      requestId,
      direction: 'OUTBOUND' as const,
      type: 'TEXT' as const,
      text: 'Mensagem internacional simulada',
      status: 'PENDING' as const,
      isFromMe: true,
      rawMetadata: { source: 'manual_outbound_send' },
    };

    const attempts = await Promise.allSettled([
      prisma.whatsAppMessage.create({ data }),
      prisma.whatsAppMessage.create({ data }),
    ]);

    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(
      await prisma.whatsAppMessage.count({
        where: { whatsAppConnectionId: connection.id, requestId },
      }),
    ).toBe(1);
    await expect(
      prisma.whatsAppConversation.findUniqueOrThrow({ where: { id: conversation.id } }),
    ).resolves.toMatchObject({
      phone: '+14076390665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
  });

  it('persists one manual international PIX dispatch under concurrent retries', async () => {
    const connection = await createConnection();
    const requestId = unique('PHONE-INTERNATIONAL-PIX-MANUAL1');
    const data = {
      whatsAppConnectionId: connection.id,
      phone: '14076390665',
      body: 'Cobranca PIX internacional simulada',
      origin: 'MANUAL' as const,
      status: 'PENDING' as const,
      requestId,
      idempotencyKey: requestId,
    };

    const attempts = await Promise.allSettled([
      prisma.messageDispatch.create({ data }),
      prisma.messageDispatch.create({ data }),
    ]);

    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);
    await expect(prisma.messageDispatch.findMany({ where: { requestId } })).resolves.toEqual([
      expect.objectContaining({
        phone: '14076390665',
        origin: 'MANUAL',
        status: 'PENDING',
      }),
    ]);
  });

  it('persists an international PDF and following text in order without changing identity', async () => {
    const connection = await createConnection();
    const conversation = await createConversation(connection.id, {
      phone: '+14076390665',
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
    });
    const documentProviderId = unique('PHONE-INTERNATIONAL-PDF');
    const textProviderId = unique('PHONE-INTERNATIONAL-TEXT');
    const documentSentAt = new Date('2026-10-22T17:00:00.000Z');
    const textSentAt = new Date('2026-10-22T17:00:01.000Z');

    await prisma.$transaction(async (tx) => {
      await tx.whatsAppMessage.create({
        data: {
          conversationId: conversation.id,
          whatsAppConnectionId: connection.id,
          provider: 'KIRAGO',
          providerMessageId: documentProviderId,
          direction: 'INBOUND',
          type: 'DOCUMENT',
          text: null,
          mediaMimeType: 'application/pdf',
          mediaFileName: 'comprovante.pdf',
          mediaSizeBytes: 789,
          status: 'SENT',
          sentAt: documentSentAt,
          isFromMe: false,
          rawMetadata: {
            source: 'webhook',
            originalType: 'document',
            providerJids: { lids: ['123456789012345@lid'] },
          },
        },
      });
      await tx.whatsAppMessage.create({
        data: {
          conversationId: conversation.id,
          whatsAppConnectionId: connection.id,
          provider: 'KIRAGO',
          providerMessageId: textProviderId,
          direction: 'INBOUND',
          type: 'TEXT',
          text: 'Muito obrigado',
          status: 'SENT',
          sentAt: textSentAt,
          isFromMe: false,
          rawMetadata: { source: 'webhook', originalType: 'text' },
        },
      });
      await tx.whatsAppConversation.update({
        where: { id: conversation.id },
        data: {
          lastMessageAt: textSentAt,
          lastMessagePreview: 'Muito obrigado',
          unreadCount: { increment: 2 },
        },
      });
    });

    await expect(
      prisma.whatsAppMessage.findMany({
        where: { conversationId: conversation.id },
        orderBy: [{ sentAt: 'asc' }, { createdAt: 'asc' }],
        select: {
          providerMessageId: true,
          type: true,
          text: true,
          mediaMimeType: true,
          mediaFileName: true,
        },
      }),
    ).resolves.toEqual([
      {
        providerMessageId: documentProviderId,
        type: 'DOCUMENT',
        text: null,
        mediaMimeType: 'application/pdf',
        mediaFileName: 'comprovante.pdf',
      },
      {
        providerMessageId: textProviderId,
        type: 'TEXT',
        text: 'Muito obrigado',
        mediaMimeType: null,
        mediaFileName: null,
      },
    ]);
    await expect(
      prisma.whatsAppConversation.findUniqueOrThrow({ where: { id: conversation.id } }),
    ).resolves.toMatchObject({
      phoneNormalized: '14076390665',
      phoneE164: '+14076390665',
      lastMessagePreview: 'Muito obrigado',
      unreadCount: 2,
    });
  });

  async function createConnection() {
    const connection = await prisma.whatsAppConnection.create({
      data: {
        name: unique('PHONE-WHATSAPP1-CONNECTION'),
        providerTokenEncrypted: unique('encrypted-token'),
      },
    });
    createdConnectionIds.add(connection.id);
    return connection;
  }

  async function createConversation(
    whatsAppConnectionId: string,
    input: {
      phone: string;
      phoneNormalized: string;
      phoneE164: string;
      lastMessagePreview?: string;
      unreadCount?: number;
    },
  ) {
    const conversation = await prisma.whatsAppConversation.create({
      data: {
        whatsAppConnectionId,
        ...input,
      },
    });
    createdConversationIds.add(conversation.id);
    return conversation;
  }
});

function unique(prefix: string) {
  return `${prefix}-${randomUUID()}`;
}
