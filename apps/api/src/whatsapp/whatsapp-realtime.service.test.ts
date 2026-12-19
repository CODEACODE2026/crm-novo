import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import type { AuthSessionRevocationEvent } from '../auth/auth-session-events.service';
import { WhatsAppRealtimeService } from './whatsapp-realtime.service';

const authenticatedUser = {
  id: 'user-id',
  name: 'Admin',
  email: 'admin@example.com',
  role: 'ADMIN' as const,
  authVersion: 1,
  sessionFamilyId: 'family-id',
  sessionId: 'session-id',
};

function realtimeService() {
  const service = new WhatsAppRealtimeService(
    { isSessionActive: vi.fn().mockResolvedValue(true) } as never,
    { subscribe: vi.fn().mockReturnValue(() => undefined) } as never,
  );
  service.onModuleInit();
  return service;
}

function sseClient() {
  const request = new EventEmitter();
  const response = Object.assign(new EventEmitter(), {
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
  });

  return { request, response };
}

describe('WhatsAppRealtimeService', () => {
  it('connects an SSE subscriber with safe headers and removes it on disconnect', () => {
    const service = realtimeService();
    const { request, response } = sseClient();

    service.subscribe(request as never, response as never, authenticatedUser);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream');
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache, no-transform');
    expect(response.setHeader).toHaveBeenCalledWith('X-Accel-Buffering', 'no');
    expect(service.subscriberCount()).toBe(1);

    request.emit('close');

    expect(service.subscriberCount()).toBe(0);
  });

  it('broadcasts minimal message events with direction to multiple subscribers', () => {
    const service = realtimeService();
    const first = sseClient();
    const second = sseClient();

    service.subscribe(first.request as never, first.response as never, authenticatedUser);
    service.subscribe(second.request as never, second.response as never, authenticatedUser);
    service.emitMessageCreated('conversation-1', 'message-1', 'INBOUND');

    for (const client of [first, second]) {
      const writes = client.response.write.mock.calls.map(([chunk]) => String(chunk)).join('');
      expect(writes).toContain('event: message.created');
      expect(writes).toContain('"conversationId":"conversation-1"');
      expect(writes).toContain('"messageId":"message-1"');
      expect(writes).toContain('"direction":"INBOUND"');
      expect(writes).not.toContain('phone');
      expect(writes).not.toContain('text');
      expect(writes).not.toContain('media');
    }
  });

  it('keeps non-created realtime events compatible without direction', () => {
    const service = realtimeService();
    const { request, response } = sseClient();

    service.subscribe(request as never, response as never, authenticatedUser);
    service.emitConversationUpdated('conversation-1');
    service.emitMessageUpdated('conversation-1', 'message-1');

    const writes = response.write.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(writes).toContain('event: conversation.updated');
    expect(writes).toContain('event: message.updated');
    expect(writes).not.toContain('"direction"');
  });

  it('broadcasts sanitized ephemeral conversation presence events', () => {
    const service = realtimeService();
    const { request, response } = sseClient();

    service.subscribe(request as never, response as never, authenticatedUser);
    service.emitConversationPresence('conversation-1', 'recording_audio');
    service.emitConversationPresence('conversation-1', null);

    const writes = response.write.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(writes).toContain('event: conversation.presence');
    expect(writes).toContain('"conversationId":"conversation-1"');
    expect(writes).toContain('"state":"recording_audio"');
    expect(writes).toContain('"state":null');
    expect(writes).not.toContain('phone');
    expect(writes).not.toContain('jid');
    expect(writes).not.toContain('lid');
    expect(writes).not.toContain('token');
  });

  it('sends heartbeat pings without message payload data', async () => {
    vi.useFakeTimers();
    const service = realtimeService();
    const { request, response } = sseClient();

    service.subscribe(request as never, response as never, authenticatedUser);
    await vi.advanceTimersByTimeAsync(25000);

    const writes = response.write.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(writes).toContain('event: ping');
    expect(writes).toContain('data: {}');
    expect(writes).not.toContain('conversationId');

    service.onModuleDestroy();
    vi.useRealTimers();
  });

  it('closes matching SSE subscribers when the session family is revoked', () => {
    let revoke: ((event: AuthSessionRevocationEvent) => void) | null = null;
    const service = new WhatsAppRealtimeService(
      { isSessionActive: vi.fn().mockResolvedValue(true) } as never,
      {
        subscribe: vi.fn((listener: (event: AuthSessionRevocationEvent) => void) => {
          revoke = listener;
          return () => undefined;
        }),
      } as never,
    );
    service.onModuleInit();
    const { request, response } = sseClient();
    service.subscribe(request as never, response as never, authenticatedUser);

    const publish = revoke as unknown as (event: {
      scope: 'family';
      familyId: string;
      userId: string;
    }) => void;
    publish({ scope: 'family', familyId: 'family-id', userId: 'user-id' });

    expect(response.end).toHaveBeenCalledOnce();
    expect(service.subscriberCount()).toBe(0);
  });
});
