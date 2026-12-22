import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { WhatsAppGroupAdminOperation } from '@prisma/client';
import { KiragoProviderError } from '../whatsapp/kirago/kirago-provider.error';
import { WhatsAppGroupAdminService } from './whatsapp-group-admin.service';
import type { KiragoGroupMutationData, KiragoGroupsEnvelope } from './kirago-groups.contracts';

const connectionId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const actorUserId = '33333333-3333-4333-8333-333333333333';
const groupJid = '120363000001@g.us';
const group = {
  jid: groupJid,
  name: 'Equipe',
  ownerJid: '5544000000000@s.whatsapp.net',
  topic: 'Campo',
  participants: [
    { jid: '5544999999999@s.whatsapp.net', isAdmin: true, isSuperAdmin: false },
    { jid: '5544888888888@s.whatsapp.net', isAdmin: false, isSuperAdmin: false },
  ],
  participantCount: 2,
  selfRole: 'ADMIN',
  identityMatched: true,
  isAnnounce: false,
  isEphemeral: false,
  isLocked: false,
  disappearingTimer: null,
  groupCreated: null,
  nameSetAt: null,
  participantVersionId: null,
  announceVersionId: null,
};

type OperationWrite = Record<string, unknown> & {
  stateCheckCount?: { increment?: number };
};

function fixture(
  overrides: {
    existing?: WhatsAppGroupAdminOperation | null;
    provider?: KiragoGroupsEnvelope<KiragoGroupMutationData>;
  } = {},
) {
  const created: WhatsAppGroupAdminOperation = {
    id: '44444444-4444-4444-8444-444444444444',
    whatsAppConnectionId: connectionId,
    groupId: '55555555-5555-4555-8555-555555555555',
    groupJid,
    requestId,
    scopeKey: `${connectionId}:${groupJid}:NAME`,
    operation: 'NAME',
    payloadFingerprint: 'fingerprint',
    stateValueDigest: null,
    targetDigests: [],
    targetCount: 0,
    status: 'PENDING',
    errorCode: null,
    resultGroupJid: null,
    actorUserId,
    confirmedAt: null,
    lastStateCheckedAt: null,
    stateCheckCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const prisma = {
    whatsAppGroup: { upsert: vi.fn().mockResolvedValue({ id: created.groupId }) },
    whatsAppGroupAdminOperation: {
      findUnique: vi.fn().mockResolvedValue(overrides.existing ?? null),
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn(
        async ({ data }: { data: OperationWrite }) =>
          await Promise.resolve({ ...created, ...data }),
      ),
      update: vi.fn(
        async ({ data }: { data: OperationWrite }) =>
          await Promise.resolve({
            ...created,
            ...data,
            stateCheckCount: data.stateCheckCount?.increment ?? 0,
          }),
      ),
    },
  };
  const groups = {
    authorizeAdministration: vi.fn().mockResolvedValue({ instanceToken: 'token', group }),
    authorizeConnection: vi.fn().mockResolvedValue({ instanceToken: 'token' }),
    refreshAfterAdministration: vi.fn().mockResolvedValue(group),
  };
  const kirago = {
    updateName: vi
      .fn()
      .mockResolvedValue(
        overrides.provider ?? { code: 200, success: true, data: { Details: 'updated' } },
      ),
    updateParticipants: vi
      .fn()
      .mockResolvedValue({ code: 200, success: true, data: { Details: 'ok' } }),
  };
  const service = new WhatsAppGroupAdminService(
    { get: vi.fn().mockReturnValue('true') } as never,
    prisma as never,
    groups as never,
    kirago as never,
  );
  return { service, prisma, groups, kirago, created };
}

describe('WhatsAppGroupAdminService', () => {
  it('persists sanitized intent before the exact remote mutation and refreshes after confirmation', async () => {
    const { service, prisma, kirago, groups } = fixture();
    const result = await service.name(
      groupJid,
      { connectionId, requestId, name: ' Novo nome ' },
      actorUserId,
    );

    expect(prisma.whatsAppGroupAdminOperation.create).toHaveBeenCalledBefore(kirago.updateName);
    expect(kirago.updateName).toHaveBeenCalledWith('token', groupJid, 'Novo nome');
    expect(groups.refreshAfterAdministration).toHaveBeenCalledWith(connectionId, groupJid);
    expect(result.operation.status).toBe('CONFIRMED');
    const data: OperationWrite | undefined =
      prisma.whatsAppGroupAdminOperation.create.mock.calls[0]?.[0]?.data;
    expect(JSON.stringify(data)).not.toContain('Novo nome');
  });

  it('requires explicit confirmation for removal and demotion', async () => {
    const { service } = fixture();
    await expect(
      service.participants(
        groupJid,
        {
          connectionId,
          requestId,
          phones: ['5544888888888'],
          action: 'remove',
          confirmed: false,
        },
        actorUserId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks administration after scope revocation before ledger or provider effects', async () => {
    const { service, prisma, groups, kirago } = fixture();
    groups.authorizeAdministration.mockRejectedValueOnce(
      new ForbiddenException('Grupos nao autorizados para esta conexao.'),
    );

    await expect(
      service.name(groupJid, { connectionId, requestId, name: 'Bloqueado' }, actorUserId),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.whatsAppGroupAdminOperation.create).not.toHaveBeenCalled();
    expect(kirago.updateName).not.toHaveBeenCalled();
  });

  it('marks timeouts uncertain and never dispatches the same request automatically again', async () => {
    const timeout = new KiragoProviderError('KIRAGO_TIMEOUT', 'timeout', 504);
    const first = fixture();
    first.kirago.updateName.mockRejectedValueOnce(timeout);
    await expect(
      first.service.name(groupJid, { connectionId, requestId, name: 'Novo nome' }, actorUserId),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(JSON.stringify(first.prisma.whatsAppGroupAdminOperation.update.mock.calls)).toContain(
      'UNCERTAIN',
    );

    const uncertain: WhatsAppGroupAdminOperation = {
      ...first.created,
      status: 'UNCERTAIN',
      payloadFingerprint: 'different',
    };
    const duplicate = fixture({ existing: uncertain });
    await expect(
      duplicate.service.name(groupJid, { connectionId, requestId, name: 'Novo nome' }, actorUserId),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(duplicate.kirago.updateName).not.toHaveBeenCalled();
  });
});
