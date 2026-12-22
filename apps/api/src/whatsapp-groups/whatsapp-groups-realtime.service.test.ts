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
  it('disconnects only the revoked family and keeps another family isolated', () => {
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
    );
    service.onModuleInit();
    const first = transport();
    const second = transport();
    service.subscribe(first.request as never, first.response as never, {
      id: 'user-1',
      name: 'Admin',
      email: 'admin@example.test',
      role: 'ADMIN',
      sessionId: 'session-1',
      sessionFamilyId: 'family-1',
      authVersion: 1,
    });
    service.subscribe(second.request as never, second.response as never, {
      id: 'user-1',
      name: 'Admin',
      email: 'admin@example.test',
      role: 'ADMIN',
      sessionId: 'session-2',
      sessionFamilyId: 'family-2',
      authVersion: 1,
    });

    listener?.({ scope: 'family', familyId: 'family-1', userId: 'user-1' });
    service.emit({ type: 'group.read.updated', groupId: 'group-1', occurredAt: '2026-12-22' });

    expect(first.response.end).toHaveBeenCalledOnce();
    expect(second.response.end).not.toHaveBeenCalled();
    expect(second.response.write).toHaveBeenCalledWith(
      expect.stringContaining('group.read.updated'),
    );
    service.onModuleDestroy();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('accepts a clean reconnect after user revocation without retaining the old subscriber', () => {
    let listener: ((event: AuthSessionRevocationEvent) => void) | undefined;
    const service = new WhatsAppGroupsRealtimeService(
      { isSessionActive: vi.fn().mockResolvedValue(true) } as never,
      { subscribe: (value: typeof listener) => ((listener = value), () => undefined) } as never,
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
    service.subscribe(oldConnection.request as never, oldConnection.response as never, user);
    listener?.({ scope: 'user', userId: 'user-1' });

    const reconnected = transport();
    service.subscribe(reconnected.request as never, reconnected.response as never, {
      ...user,
      sessionId: 'session-new',
      sessionFamilyId: 'family-new',
    });
    service.emit({ type: 'group.message.created', groupId: 'group-1', occurredAt: '2026-12-22' });

    expect(oldConnection.response.end).toHaveBeenCalledOnce();
    expect(oldConnection.response.write).toHaveBeenCalledTimes(1);
    expect(reconnected.response.write).toHaveBeenCalledWith(
      expect.stringContaining('group.message.created'),
    );
    service.onModuleDestroy();
  });
});
