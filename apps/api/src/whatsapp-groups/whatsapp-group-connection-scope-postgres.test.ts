import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WhatsAppGroupConnectionScopeService } from './whatsapp-group-connection-scope.service';

const databaseUrl = process.env.WHATSAPP_GROUPS_POSTGRES_DATABASE_URL;
const describePg = databaseUrl ? describe : describe.skip;

describePg('WhatsApp group connection scope on disposable PostgreSQL', () => {
  const prisma = new PrismaClient({
    datasourceUrl: databaseUrl ?? 'postgresql://disabled:disabled@127.0.0.1:1/disabled',
  });
  const prefix = `scope-pg-${randomUUID()}`;
  const actorUserId = randomUUID();
  let service: WhatsAppGroupConnectionScopeService;
  let connectionId: string;

  beforeAll(async () => {
    service = new WhatsAppGroupConnectionScopeService(prisma as never, { emit: vi.fn() } as never);
    const connection = await prisma.whatsAppConnection.create({
      data: {
        name: prefix,
        provider: 'KIRAGO',
        providerInstanceName: prefix,
        providerTokenEncrypted: 'not-used',
        status: 'CONNECTED',
        connected: true,
        loggedIn: true,
      },
    });
    connectionId = connection.id;
  });

  afterAll(async () => {
    await prisma.whatsAppGroupConnectionScopeAudit.deleteMany({
      where: { connection: { name: { startsWith: prefix } } },
    });
    await prisma.whatsAppGroup.deleteMany({
      where: { connection: { name: { startsWith: prefix } } },
    });
    await prisma.whatsAppConnection.deleteMany({ where: { name: { startsWith: prefix } } });
    await prisma.$disconnect();
  });

  it('defaults false and serializes concurrent authorization updates', async () => {
    await expect(service.isAuthorized(connectionId)).resolves.toBe(false);
    const attempts = await Promise.allSettled([
      service.update(
        connectionId,
        { authorized: true, requestId: randomUUID(), expectedVersion: 0 },
        actorUserId,
      ),
      service.update(
        connectionId,
        { authorized: true, requestId: randomUUID(), expectedVersion: 0 },
        actorUserId,
      ),
    ]);
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1);
    const stored = await prisma.whatsAppConnection.findUniqueOrThrow({
      where: { id: connectionId },
    });
    expect(stored).toMatchObject({ groupsAuthorized: true, groupsAuthorizationVersion: 1 });
    await expect(
      prisma.whatsAppGroupConnectionScopeAudit.count({
        where: { whatsAppConnectionId: connectionId },
      }),
    ).resolves.toBe(1);
  });

  it('preserves configuration on reconnect, history on disable and blocks inheritance by replacement', async () => {
    await prisma.whatsAppConnection.update({
      where: { id: connectionId },
      data: { status: 'DISCONNECTED', connected: false, loggedIn: false },
    });
    await prisma.whatsAppConnection.update({
      where: { id: connectionId },
      data: { status: 'CONNECTED', connected: true, loggedIn: true },
    });
    await expect(service.isAuthorized(connectionId)).resolves.toBe(true);

    const reconnectLease = await service.captureAuthorized(connectionId);
    await expect(service.assertCurrent(reconnectLease)).resolves.toBeUndefined();
    await prisma.whatsAppConnection.update({
      where: { id: connectionId },
      data: { providerTokenEncrypted: 'replacement-session-token' },
    });
    await expect(service.assertCurrent(reconnectLease)).rejects.toThrow(
      'Autorizacao ou identidade da conexao mudou durante a operacao de grupos.',
    );
    await prisma.whatsAppConnection.update({
      where: { id: connectionId },
      data: { providerTokenEncrypted: 'not-used' },
    });

    const authorizationLease = await service.captureAuthorized(connectionId);
    await prisma.whatsAppGroup.create({
      data: { whatsAppConnectionId: connectionId, jid: `${randomUUID()}@g.us`, name: 'Preservado' },
    });
    await service.update(
      connectionId,
      { authorized: false, requestId: randomUUID(), expectedVersion: 1 },
      actorUserId,
    );
    await expect(service.assertCurrent(authorizationLease)).rejects.toThrow(
      'Grupos nao autorizados para esta conexao WhatsApp.',
    );
    await expect(
      prisma.whatsAppGroup.count({ where: { whatsAppConnectionId: connectionId } }),
    ).resolves.toBe(1);
    const replacement = await prisma.whatsAppConnection.create({
      data: {
        name: `${prefix}-replacement`,
        provider: 'KIRAGO',
        providerInstanceName: `${prefix}-replacement`,
        providerTokenEncrypted: 'not-used',
      },
    });
    expect(replacement).toMatchObject({ groupsAuthorized: false, groupsAuthorizationVersion: 0 });
  });
});
