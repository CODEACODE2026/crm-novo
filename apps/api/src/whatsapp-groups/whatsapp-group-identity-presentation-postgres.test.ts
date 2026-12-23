import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WhatsAppGroupConnectionScopeService } from './whatsapp-group-connection-scope.service';
import { WhatsAppGroupsService } from './whatsapp-groups.service';

const databaseUrl = process.env.WHATSAPP_GROUPS_POSTGRES_DATABASE_URL;
const describePg = databaseUrl ? describe : describe.skip;

describePg('WhatsApp group identity presentation on disposable PostgreSQL', () => {
  const prisma = new PrismaClient({
    datasourceUrl: databaseUrl ?? 'postgresql://disabled:disabled@127.0.0.1:1/disabled',
  });
  const connectionId = randomUUID();
  const groupJid = '120363000075@g.us';
  const participantJid = '123456789012345@lid';
  let service: WhatsAppGroupsService;

  beforeAll(async () => {
    await prisma.whatsAppConnection.create({
      data: {
        id: connectionId,
        name: `identity-presentation-${connectionId}`,
        provider: 'KIRAGO',
        providerInstanceName: `identity-presentation-${connectionId}`,
        providerTokenEncrypted: 'not-used',
        status: 'CONNECTED',
        connected: true,
        loggedIn: true,
        groupsAuthorized: true,
      },
    });
    await prisma.whatsAppGroup.create({
      data: {
        whatsAppConnectionId: connectionId,
        jid: groupJid,
        name: 'Identidade local',
        memberships: {
          create: { participantJid, displayName: 'Nome local exato' },
        },
      },
    });
    service = new WhatsAppGroupsService(
      {
        get: (key: string) =>
          ['WHATSAPP_GROUPS_ENABLED', 'WHATSAPP_GROUPS_PERSISTENCE_ENABLED'].includes(key)
            ? 'true'
            : undefined,
      } as never,
      prisma as never,
      { decrypt: vi.fn().mockReturnValue('instance-token') } as never,
      {
        list: vi.fn().mockResolvedValue({
          success: true,
          data: {
            Groups: [
              {
                JID: groupJid,
                Name: 'Identidade local',
                Participants: [{ JID: participantJid }],
              },
            ],
          },
        }),
        identity: vi.fn().mockResolvedValue({ success: true, data: { LID: participantJid } }),
      } as never,
      new WhatsAppGroupConnectionScopeService(prisma as never, { emit: vi.fn() } as never),
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
      {
        resolve: vi.fn().mockResolvedValue(new Set([participantJid])),
        invalidate: vi.fn(),
      } as never,
    );
  });

  afterAll(async () => {
    await prisma.whatsAppGroup.deleteMany({ where: { whatsAppConnectionId: connectionId } });
    await prisma.whatsAppConnection.deleteMany({ where: { id: connectionId } });
    await prisma.$disconnect();
  });

  it('reads an exact local alias without creating or linking a CRM client', async () => {
    const clientsBefore = await prisma.client.count();
    const result = await service.list({ connectionId });
    const clientsAfter = await prisma.client.count();

    expect(result.items[0]?.participants[0]).toMatchObject({
      jid: participantJid,
      displayName: 'Nome local exato',
      identityStatus: 'LOCAL_EXACT',
    });
    expect(clientsAfter).toBe(clientsBefore);
  });
});
