import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WhatsAppGroupRoleFilter } from './dto/list-whatsapp-groups.dto';
import { WhatsAppGroupsService } from './whatsapp-groups.service';

const connection = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Principal',
  phone: '5544999999999',
  providerUserId: null,
  providerTokenEncrypted: 'encrypted-token',
};

const groups = [
  {
    JID: '120363000001@g.us',
    Name: 'Operacao',
    OwnerJID: '5544888888888@s.whatsapp.net',
    Participants: [
      { JID: '5544999999999@s.whatsapp.net', IsAdmin: true },
      { JID: '5544888888888@s.whatsapp.net', IsSuperAdmin: true },
    ],
    Topic: 'Grupo administrado',
  },
  {
    JID: '120363000002@g.us',
    Name: 'Parceiros',
    Participants: [{ JID: '5544999999999@s.whatsapp.net' }],
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('WhatsAppGroupsService', () => {
  let list: ReturnType<typeof vi.fn>;
  let info: ReturnType<typeof vi.fn>;
  let identity: ReturnType<typeof vi.fn>;
  let avatar: ReturnType<typeof vi.fn>;
  let resolveIdentity: ReturnType<typeof vi.fn>;
  let findStoredGroups: ReturnType<typeof vi.fn>;
  let scopeListener: ((event: { connectionId: string; authorized: boolean }) => void) | undefined;
  let currentLease: {
    connectionId: string;
    authorizationVersion: number;
    identityHash: string;
  };
  let captureAuthorized: ReturnType<typeof vi.fn>;
  let assertCurrent: ReturnType<typeof vi.fn>;
  let service: WhatsAppGroupsService;

  beforeEach(() => {
    list = vi.fn().mockResolvedValue({ success: true, data: { Groups: groups } });
    info = vi.fn().mockResolvedValue({ success: true, data: groups[0] });
    identity = vi.fn().mockResolvedValue({
      success: true,
      data: { JID: '5544999999999@s.whatsapp.net' },
    });
    avatar = vi.fn();
    resolveIdentity = vi.fn().mockResolvedValue(new Set(['5544999999999@s.whatsapp.net']));
    findStoredGroups = vi.fn().mockResolvedValue([]);
    currentLease = {
      connectionId: connection.id,
      authorizationVersion: 1,
      identityHash: 'session-a',
    };
    captureAuthorized = vi.fn(() => Promise.resolve({ ...currentLease }));
    assertCurrent = vi.fn((lease: typeof currentLease) => {
      if (
        lease.authorizationVersion !== currentLease.authorizationVersion ||
        lease.identityHash !== currentLease.identityHash
      ) {
        return Promise.reject(new ForbiddenException('stale scope'));
      }
      return Promise.resolve();
    });
    scopeListener = undefined;
    service = new WhatsAppGroupsService(
      {
        get: (key: string) =>
          key === 'WHATSAPP_GROUPS_ENABLED'
            ? 'true'
            : key === 'WHATSAPP_GROUPS_CACHE_TTL_SECONDS'
              ? '30'
              : undefined,
      } as never,
      {
        whatsAppConnection: {
          findFirst: vi.fn().mockResolvedValue(connection),
          findMany: vi
            .fn()
            .mockResolvedValue([
              { id: connection.id, name: connection.name, phone: connection.phone },
            ]),
        },
        whatsAppGroup: { findMany: findStoredGroups },
      } as never,
      { decrypt: vi.fn().mockReturnValue('instance-token') } as never,
      { list, info, identity, avatar } as never,
      {
        captureAuthorized,
        assertCurrent,
        assertRecordCurrent: vi.fn(),
      } as never,
      {
        subscribe: vi.fn(
          (listener: (event: { connectionId: string; authorized: boolean }) => void) => {
            scopeListener = listener;
            return () => undefined;
          },
        ),
      } as never,
      { resolve: resolveIdentity, invalidate: vi.fn() } as never,
    );
    service.onModuleInit();
  });

  it('classifies roles by exact JID and filters without one info call per group', async () => {
    const administered = await service.list({
      connectionId: connection.id,
      role: WhatsAppGroupRoleFilter.ADMINISTERED,
    });
    const participating = await service.list({
      connectionId: connection.id,
      role: WhatsAppGroupRoleFilter.PARTICIPATING,
    });

    expect(administered.items.map((group) => group.selfRole)).toEqual(['ADMIN']);
    expect(participating.items.map((group) => group.selfRole)).toEqual(['MEMBER']);
    expect(list).toHaveBeenCalledTimes(1);
    expect(identity).toHaveBeenCalledTimes(1);
    expect(info).not.toHaveBeenCalled();
  });

  it('serves detail from the bounded list cache and keeps avatar provider calls blocked', async () => {
    await service.list({ connectionId: connection.id });
    const detail = await service.detail(connection.id, groups[0]!.JID);
    const avatarCapability = service.avatarCapability(groups[0]!.JID);

    expect(detail.name).toBe('Operacao');
    expect(info).not.toHaveBeenCalled();
    expect(avatar).not.toHaveBeenCalled();
    expect(avatarCapability).toEqual({
      available: false,
      fallback: true,
      reason: 'UNVERIFIED_SUCCESS_ENVELOPE',
    });
  });

  it('uses only exact same-connection membership evidence for display names', async () => {
    findStoredGroups.mockResolvedValueOnce([
      {
        jid: groups[0]!.JID,
        memberships: [
          {
            participantJid: '5544888888888@s.whatsapp.net',
            displayName: 'Operador local',
          },
        ],
      },
    ]);

    const result = await service.list({ connectionId: connection.id });

    expect(result.items[0]?.participants).toEqual([
      expect.objectContaining({ displayName: null, identityStatus: 'UNRESOLVED' }),
      expect.objectContaining({
        displayName: 'Operador local',
        identityStatus: 'LOCAL_EXACT',
      }),
    ]);
    expect(JSON.stringify(findStoredGroups.mock.calls[0]?.[0])).toContain(connection.id);
  });

  it('keeps unresolved identity in its explicit fail-closed filter', async () => {
    resolveIdentity.mockResolvedValueOnce(new Set());
    const result = await service.list({
      connectionId: connection.id,
      role: WhatsAppGroupRoleFilter.UNKNOWN,
    });

    expect(result.items).toHaveLength(2);
    expect(result.items.every((group) => group.selfRole === 'UNKNOWN')).toBe(true);
  });

  it('authorizes the exact active group identity and blocks unknown membership', async () => {
    await expect(service.authorizeMessaging(connection.id, groups[0]!.JID)).resolves.toMatchObject({
      instanceToken: 'instance-token',
      group: { jid: groups[0]!.JID, selfRole: 'ADMIN', identityMatched: true },
    });

    resolveIdentity.mockResolvedValueOnce(new Set(['unknown@s.whatsapp.net']));
    info.mockResolvedValueOnce({
      success: true,
      data: {
        ...groups[0],
        Participants: [{ JID: '5544888888888@s.whatsapp.net', IsSuperAdmin: true }],
      },
    });
    await expect(service.authorizeMessaging(connection.id, groups[0]!.JID)).rejects.toThrow(
      'Identidade da conexao nao confirmada como participante.',
    );
  });

  it('requires a remotely confirmed admin role for mutations while allowing a member to leave', async () => {
    info.mockResolvedValue({ success: true, data: groups[1] });
    await expect(service.authorizeAdministration(connection.id, groups[1]!.JID)).rejects.toThrow(
      'Somente administradores confirmados podem alterar o grupo.',
    );
    await expect(
      service.authorizeAdministration(connection.id, groups[1]!.JID, true),
    ).resolves.toMatchObject({ group: { selfRole: 'MEMBER', identityMatched: true } });
  });

  it.each(['list', 'identity'] as const)(
    'rejects and does not cache when scope is revoked during remote %s',
    async (stage) => {
      const pending = deferred<never>();
      if (stage === 'list') list.mockReturnValueOnce(pending.promise);
      else identity.mockReturnValueOnce(pending.promise);

      const operation = service.list({ connectionId: connection.id });
      await vi.waitFor(() => {
        expect(stage === 'list' ? list : identity).toHaveBeenCalledTimes(1);
      });
      currentLease = { ...currentLease, authorizationVersion: 2 };
      scopeListener?.({ connectionId: connection.id, authorized: false });
      pending.resolve(
        (stage === 'list'
          ? { success: true, data: { Groups: groups } }
          : { success: true, data: { JID: '5544999999999@s.whatsapp.net' } }) as never,
      );

      await expect(operation).rejects.toBeInstanceOf(ForbiddenException);
      currentLease = { ...currentLease, authorizationVersion: 3 };
      scopeListener?.({ connectionId: connection.id, authorized: true });
      await expect(service.list({ connectionId: connection.id })).resolves.toMatchObject({
        total: 2,
      });
      expect(list).toHaveBeenCalledTimes(2);
    },
  );

  it('rejects revocation while exact local names are resolving and never reuses the stale result', async () => {
    const pendingNames = deferred<never>();
    findStoredGroups.mockReturnValueOnce(pendingNames.promise);
    const operation = service.list({ connectionId: connection.id });
    await vi.waitFor(() => expect(findStoredGroups).toHaveBeenCalledTimes(1));

    currentLease = { ...currentLease, authorizationVersion: 2 };
    scopeListener?.({ connectionId: connection.id, authorized: false });
    pendingNames.resolve([] as never);

    await expect(operation).rejects.toBeInstanceOf(ForbiddenException);
    currentLease = { ...currentLease, authorizationVersion: 3 };
    scopeListener?.({ connectionId: connection.id, authorized: true });
    await service.list({ connectionId: connection.id });
    expect(list).toHaveBeenCalledTimes(2);
    expect(findStoredGroups).toHaveBeenCalledTimes(2);
  });

  it('allows a new authorized generation without letting the older list overwrite its cache', async () => {
    const staleList = deferred<never>();
    list.mockReturnValueOnce(staleList.promise);
    const staleOperation = service.list({ connectionId: connection.id });
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    currentLease = { ...currentLease, authorizationVersion: 2 };
    scopeListener?.({ connectionId: connection.id, authorized: false });
    currentLease = { ...currentLease, authorizationVersion: 3, identityHash: 'session-b' };
    scopeListener?.({ connectionId: connection.id, authorized: true });

    await expect(service.list({ connectionId: connection.id })).resolves.toMatchObject({
      total: 2,
    });
    staleList.resolve({ success: true, data: { Groups: groups } } as never);
    await expect(staleOperation).rejects.toBeInstanceOf(ForbiddenException);

    await expect(service.list({ connectionId: connection.id })).resolves.toMatchObject({
      total: 2,
    });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('fails closed when the feature flag is absent or disabled', async () => {
    const disabled = new WhatsAppGroupsService(
      { get: () => undefined } as never,
      {} as never,
      { assertAuthorized: vi.fn().mockResolvedValue(undefined) } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    expect(disabled.capabilities().enabled).toBe(false);
    await expect(disabled.list({ connectionId: connection.id })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
