import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NormalizedWhatsAppMessage } from '../whatsapp/kirago/kirago-webhook-normalizer';
import { WhatsAppGroupMessagesService } from './whatsapp-group-messages.service';

const databaseUrl = process.env.WHATSAPP_GROUPS_POSTGRES_DATABASE_URL;
const describePg = databaseUrl ? describe : describe.skip;

describePg('WhatsApp group retention on disposable PostgreSQL', () => {
  const prisma = new PrismaClient({
    datasourceUrl: databaseUrl ?? 'postgresql://disabled:disabled@127.0.0.1:1/disabled',
  });
  const connectionId = '72111111-1111-4111-8111-111111111111';
  let service: WhatsAppGroupMessagesService;

  beforeAll(async () => {
    await prisma.whatsAppConnection.create({
      data: {
        id: connectionId,
        name: 'groups-pg',
        provider: 'KIRAGO',
        providerInstanceName: 'groups-pg',
        providerTokenEncrypted: 'not-used',
        status: 'CONNECTED',
        connected: true,
        loggedIn: true,
      },
    });
    service = new WhatsAppGroupMessagesService(
      {
        get: (key: string) =>
          [
            'WHATSAPP_GROUPS_ENABLED',
            'WHATSAPP_GROUPS_RECEIVE_ENABLED',
            'WHATSAPP_GROUPS_PERSISTENCE_ENABLED',
            'WHATSAPP_GROUPS_CLEANUP_ENABLED',
          ].includes(key)
            ? 'true'
            : undefined,
      } as never,
      prisma as never,
      { emit: vi.fn() } as never,
    );
  });

  afterAll(async () => {
    await prisma.whatsAppGroup.deleteMany({ where: { whatsAppConnectionId: connectionId } });
    await prisma.whatsAppConnection.deleteMany({ where: { id: connectionId } });
    await prisma.$disconnect();
  });

  it('deduplicates atomically, caps retention by proven ephemeral expiry and cleans in a bounded batch', async () => {
    const occurredAt = new Date('2026-12-21T12:00:00Z');
    const normalized: NormalizedWhatsAppMessage = {
      kind: 'MESSAGE',
      provider: 'KIRAGO',
      instanceName: 'groups-pg',
      providerUserId: null,
      phone: null,
      contactName: 'Participante',
      messageId: 'provider-pg-1',
      direction: 'INCOMING',
      messageType: 'image',
      text: 'legenda',
      messageTimestamp: occurredAt,
      receivedAt: occurredAt,
      isGroup: true,
      groupJid: '120363000072@g.us',
      participantJid: '5544999999999@s.whatsapp.net',
      ephemeralExpirationSeconds: 3600,
      mediaMetadata: { mimetype: 'image/jpeg', size: 2048, fileName: 'foto.jpg' },
      mediaDownloadMetadata: null,
      replyContext: {
        providerMessageId: 'quoted-1',
        participant: '5544888888888@s.whatsapp.net',
        quotedText: 'anterior',
      },
      providerJids: null,
    };
    const [first, second] = await Promise.all([
      service.receive(normalized),
      service.receive(normalized),
    ]);
    expect([first, second].filter((item) => item.duplicate === false)).toHaveLength(1);
    expect(await prisma.whatsAppGroupMessage.count()).toBe(1);
    const stored = await prisma.whatsAppGroupMessage.findFirstOrThrow({
      where: { whatsAppConnectionId: connectionId },
    });
    expect(stored.ephemeralExpiresAt?.toISOString()).toBe('2026-12-21T13:00:00.000Z');
    expect(stored.expiresAt?.toISOString()).toBe('2026-12-21T13:00:00.000Z');
    expect(stored.mediaFileName).toBe('foto.jpg');
    await prisma.whatsAppGroupMessage.update({
      where: { id: stored.id },
      data: { expiresAt: new Date(0) },
    });
    expect(await service.cleanupExpiredBatch(1)).toBe(1);
    expect(await prisma.whatsAppGroupMessage.count()).toBe(0);
  });
});
