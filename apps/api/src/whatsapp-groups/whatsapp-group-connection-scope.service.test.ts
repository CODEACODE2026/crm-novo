import { ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { WhatsAppGroupConnectionScopeService } from './whatsapp-group-connection-scope.service';

describe('WhatsAppGroupConnectionScopeService', () => {
  it('fails closed for absent or disabled connections', async () => {
    const service = new WhatsAppGroupConnectionScopeService(
      { whatsAppConnection: { findUnique: vi.fn().mockResolvedValue(null) } } as never,
      { emit: vi.fn() } as never,
    );
    await expect(service.assertAuthorized('connection-id')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('updates state and audit atomically, then emits revocation', async () => {
    const emit = vi.fn();
    const tx = {
      whatsAppGroupConnectionScopeAudit: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({}),
      },
      whatsAppConnection: {
        findUnique: vi.fn().mockResolvedValue({
          id: '11111111-1111-4111-8111-111111111111',
          provider: 'KIRAGO',
          providerUserId: 'provider-user',
          providerInstanceName: 'principal',
          groupsAuthorized: true,
          groupsAuthorizationVersion: 4,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = new WhatsAppGroupConnectionScopeService(
      { $transaction: (callback: (value: typeof tx) => unknown) => callback(tx) } as never,
      { emit } as never,
    );
    await expect(
      service.update(
        '11111111-1111-4111-8111-111111111111',
        {
          authorized: false,
          requestId: '22222222-2222-4222-8222-222222222222',
          expectedVersion: 4,
        },
        '33333333-3333-4333-8333-333333333333',
      ),
    ).resolves.toMatchObject({ groupsAuthorized: false, groupsAuthorizationVersion: 5 });
    const updateInput = tx.whatsAppConnection.updateMany.mock.calls[0]?.[0] as {
      where: { groupsAuthorizationVersion: number };
    };
    expect(updateInput.where.groupsAuthorizationVersion).toBe(4);
    const auditInput = tx.whatsAppGroupConnectionScopeAudit.create.mock.calls[0]?.[0] as {
      data: {
        action: string;
        previousAuthorized: boolean;
        nextAuthorized: boolean;
        connectionIdentityHash: string;
      };
    };
    expect(auditInput.data).toMatchObject({
      action: 'DISABLED',
      previousAuthorized: true,
      nextAuthorized: false,
    });
    expect(auditInput.data.connectionIdentityHash).toMatch(/^[a-f0-9]{64}$/);
    expect(emit).toHaveBeenCalledWith({
      connectionId: '11111111-1111-4111-8111-111111111111',
      authorized: false,
      authorizationVersion: 5,
    });
  });

  it('detects authorization and session identity changes for the same UUID and phone', async () => {
    const record = {
      id: '11111111-1111-4111-8111-111111111111',
      provider: 'KIRAGO',
      providerUserId: 'provider-user',
      providerInstanceName: 'principal',
      providerTokenEncrypted: 'encrypted-session-a',
      phone: '5544999999999',
      groupsAuthorized: true,
      groupsAuthorizationVersion: 4,
    };
    const findUnique = vi.fn().mockResolvedValue({ ...record });
    const service = new WhatsAppGroupConnectionScopeService(
      { whatsAppConnection: { findUnique } } as never,
      { emit: vi.fn() } as never,
    );
    const lease = await service.captureAuthorized(record.id);

    findUnique.mockResolvedValueOnce({ ...record, providerTokenEncrypted: 'encrypted-session-b' });
    await expect(service.assertCurrent(lease)).rejects.toBeInstanceOf(ForbiddenException);

    findUnique.mockResolvedValueOnce({ ...record, groupsAuthorizationVersion: 5 });
    await expect(service.assertCurrent(lease)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a stale concurrent version without writing an audit', async () => {
    const tx = {
      whatsAppGroupConnectionScopeAudit: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
      },
      whatsAppConnection: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'connection-id',
          groupsAuthorized: false,
          groupsAuthorizationVersion: 2,
        }),
      },
    };
    const service = new WhatsAppGroupConnectionScopeService(
      { $transaction: (callback: (value: typeof tx) => unknown) => callback(tx) } as never,
      { emit: vi.fn() } as never,
    );
    await expect(
      service.update(
        'connection-id',
        { authorized: true, requestId: '22222222-2222-4222-8222-222222222222', expectedVersion: 1 },
        'actor-id',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.whatsAppGroupConnectionScopeAudit.create).not.toHaveBeenCalled();
  });
});
