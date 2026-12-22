import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { AuthSessionRevocationEvent } from '../auth/auth-session-events.service';
import { WhatsAppGroupsRealtimeService } from './whatsapp-groups-realtime.service';

function transport() {
  const request = new EventEmitter();
  const response = Object.assign(new EventEmitter(), {
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
    writableEnded: false,
  });
  return { request, response };
}

describe('WhatsApp groups revocable SSE', () => {
  it('immediately closes existing subscribers when the connection scope is revoked', async () => {
    let scopeListener: ((event: { connectionId: string; authorized: boolean }) => void) | undefined;
    const service = new WhatsAppGroupsRealtimeService(
      { isSessionActive: vi.fn().mockResolvedValue(true) } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
      { isAuthorized: vi.fn().mockResolvedValue(true), assertAuthorized: vi.fn() } as never,
      {
        subscribe: vi.fn(
          (listener: (event: { connectionId: string; authorized: boolean }) => void) => {
            scopeListener = listener;
            return () => undefined;
          },
        ),
      } as never,
    );
    service.onModuleInit();
    const active = transport();
    await service.subscribe(
      active.request as never,
      active.response as never,
      {
        id: 'user-1',
        name: 'Admin',
        email: 'admin@example.test',
        role: 'ADMIN',
        sessionId: 'session-1',
        sessionFamilyId: 'family-1',
        authVersion: 1,
      },
      'connection-1',
    );
    scopeListener?.({ connectionId: 'connection-1', authorized: false });
    expect(active.response.end).toHaveBeenCalledOnce();
    service.onModuleDestroy();
  });

  it('delivers an event only to subscribers of the same authorized connection', async () => {
    const service = new WhatsAppGroupsRealtimeService(
      { isSessionActive: vi.fn().mockResolvedValue(true) } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
      { isAuthorized: vi.fn().mockResolvedValue(true), assertAuthorized: vi.fn() } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
    );
    service.onModuleInit();
    const connectionA = transport();
    const connectionB = transport();
    const user = {
      id: 'user-1',
      name: 'Admin',
      email: 'admin@example.test',
      role: 'ADMIN' as const,
      sessionId: 'session-1',
      sessionFamilyId: 'family-1',
      authVersion: 1,
    };
    await service.subscribe(
      connectionA.request as never,
      connectionA.response as never,
      user,
      'connection-a',
    );
    await service.subscribe(
      connectionB.request as never,
      connectionB.response as never,
      user,
      'connection-b',
    );
    service.emit({
      type: 'group.message.created',
      connectionId: 'connection-a',
      groupId: 'group-a',
      occurredAt: '2026-12-22',
    });
    await vi.waitFor(() =>
      expect(connectionA.response.write).toHaveBeenCalledWith(
        expect.stringContaining('group.message.created'),
      ),
    );
    expect(connectionB.response.write).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });

  it('disconnects only the revoked family and keeps another family isolated', async () => {
    let listener: ((event: AuthSessionRevocationEvent) => void) | undefined;
    const unsubscribe = vi.fn();
    const service = new WhatsAppGroupsRealtimeService(
      { isSessionActive: vi.fn().mockResolvedValue(true) } as never,
      {
        subscribe: vi.fn((value: (event: AuthSessionRevocationEvent) => void) => {
          listener = value;
          return unsubscribe;
        }),
      } as never,
      { isAuthorized: vi.fn().mockResolvedValue(true), assertAuthorized: vi.fn() } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
    );
    service.onModuleInit();
    const first = transport();
    const second = transport();
    await service.subscribe(
      first.request as never,
      first.response as never,
      {
        id: 'user-1',
        name: 'Admin',
        email: 'admin@example.test',
        role: 'ADMIN',
        sessionId: 'session-1',
        sessionFamilyId: 'family-1',
        authVersion: 1,
      },
      'connection-1',
    );
    await service.subscribe(
      second.request as never,
      second.response as never,
      {
        id: 'user-1',
        name: 'Admin',
        email: 'admin@example.test',
        role: 'ADMIN',
        sessionId: 'session-2',
        sessionFamilyId: 'family-2',
        authVersion: 1,
      },
      'connection-1',
    );

    listener?.({ scope: 'family', familyId: 'family-1', userId: 'user-1' });
    service.emit({
      type: 'group.read.updated',
      connectionId: 'connection-1',
      groupId: 'group-1',
      occurredAt: '2026-12-22',
    });

    await vi.waitFor(() =>
      expect(second.response.write).toHaveBeenCalledWith(
        expect.stringContaining('group.read.updated'),
      ),
    );

    expect(first.response.end).toHaveBeenCalledOnce();
    expect(second.response.end).not.toHaveBeenCalled();
    service.onModuleDestroy();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('accepts a clean reconnect after user revocation without retaining the old subscriber', async () => {
    let listener: ((event: AuthSessionRevocationEvent) => void) | undefined;
    const service = new WhatsAppGroupsRealtimeService(
      { isSessionActive: vi.fn().mockResolvedValue(true) } as never,
      { subscribe: (value: typeof listener) => ((listener = value), () => undefined) } as never,
      { isAuthorized: vi.fn().mockResolvedValue(true), assertAuthorized: vi.fn() } as never,
      { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
    );
    service.onModuleInit();
    const oldConnection = transport();
    const user = {
      id: 'user-1',
      name: 'Admin',
      email: 'admin@example.test',
      role: 'ADMIN' as const,
      sessionId: 'session-old',
      sessionFamilyId: 'family-old',
      authVersion: 1,
    };
    await service.subscribe(
      oldConnection.request as never,
      oldConnection.response as never,
      user,
      'connection-1',
    );
    listener?.({ scope: 'user', userId: 'user-1' });

    const reconnected = transport();
    await service.subscribe(
      reconnected.request as never,
      reconnected.response as never,
      {
        ...user,
        sessionId: 'session-new',
        sessionFamilyId: 'family-new',
      },
      'connection-1',
    );
    service.emit({
      type: 'group.message.created',
      connectionId: 'connection-1',
      groupId: 'group-1',
      occurredAt: '2026-12-22',
    });

    await vi.waitFor(() =>
      expect(reconnected.response.write).toHaveBeenCalledWith(
        expect.stringContaining('group.message.created'),
      ),
    );

    expect(oldConnection.response.end).toHaveBeenCalledOnce();
    expect(oldConnection.response.write).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });
});
