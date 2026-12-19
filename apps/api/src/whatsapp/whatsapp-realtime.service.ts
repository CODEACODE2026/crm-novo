import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from '../auth/auth.service';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import {
  AuthSessionEventsService,
  type AuthSessionRevocationEvent,
} from '../auth/auth-session-events.service';

export type WhatsAppRealtimeEventType =
  'conversation.presence' | 'conversation.updated' | 'message.created' | 'message.updated';

export interface WhatsAppRealtimeEvent {
  type: WhatsAppRealtimeEventType;
  conversationId: string;
  direction?: 'INBOUND' | 'OUTBOUND';
  messageId?: string;
  occurredAt: string;
  state?: 'typing' | 'recording_audio' | null;
}

interface WhatsAppRealtimeSubscriber {
  id: number;
  response: Response;
  heartbeat: NodeJS.Timeout;
  familyId: string;
  sessionId: string;
  userId: string;
}

@Injectable()
export class WhatsAppRealtimeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WhatsAppRealtimeService.name);
  private readonly subscribers = new Map<number, WhatsAppRealtimeSubscriber>();
  private nextSubscriberId = 1;
  private unsubscribeRevocations: (() => void) | null = null;

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AuthSessionEventsService)
    private readonly sessionEvents: AuthSessionEventsService,
  ) {}

  onModuleInit() {
    this.unsubscribeRevocations = this.sessionEvents.subscribe((event) => {
      this.disconnectRevokedSessions(event);
    });
  }

  subscribe(request: Request, response: Response, user: AuthenticatedUser) {
    const subscriberId = this.nextSubscriberId++;

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders?.();
    response.write('retry: 5000\n\n');

    const heartbeat = setInterval(() => {
      void this.writePing(subscriberId);
    }, 25000);

    this.subscribers.set(subscriberId, {
      id: subscriberId,
      response,
      heartbeat,
      familyId: user.sessionFamilyId,
      sessionId: user.sessionId,
      userId: user.id,
    });

    this.logger.log(`SSE connected subscriber=${subscriberId} count=${this.subscribers.size}`);

    const cleanup = () => this.unsubscribe(subscriberId);
    request.on('close', cleanup);
    request.on('aborted', cleanup);
    response.on('close', cleanup);

    return subscriberId;
  }

  emitConversationUpdated(conversationId: string) {
    this.emit({
      type: 'conversation.updated',
      conversationId,
      occurredAt: new Date().toISOString(),
    });
  }

  emitMessageCreated(conversationId: string, messageId: string, direction: 'INBOUND' | 'OUTBOUND') {
    this.emit({
      type: 'message.created',
      conversationId,
      direction,
      messageId,
      occurredAt: new Date().toISOString(),
    });
  }

  emitMessageUpdated(conversationId: string, messageId: string) {
    this.emit({
      type: 'message.updated',
      conversationId,
      messageId,
      occurredAt: new Date().toISOString(),
    });
  }

  emitConversationPresence(conversationId: string, state: 'typing' | 'recording_audio' | null) {
    this.emit({
      type: 'conversation.presence',
      conversationId,
      state,
      occurredAt: new Date().toISOString(),
    });
  }

  emit(event: WhatsAppRealtimeEvent) {
    for (const subscriberId of this.subscribers.keys()) {
      this.write(subscriberId, event.type, event);
    }
  }

  subscriberCount() {
    return this.subscribers.size;
  }

  onModuleDestroy() {
    this.unsubscribeRevocations?.();
    for (const subscriberId of this.subscribers.keys()) {
      this.unsubscribe(subscriberId, true);
    }
  }

  private write(subscriberId: number, eventName: string, event: WhatsAppRealtimeEvent) {
    const subscriber = this.subscribers.get(subscriberId);

    if (!subscriber) {
      return;
    }

    try {
      subscriber.response.write(`event: ${eventName}\n`);
      subscriber.response.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch (error) {
      this.logger.warn(
        `SSE write failed subscriber=${subscriberId} count=${this.subscribers.size} message=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      this.unsubscribe(subscriberId);
    }
  }

  private async writePing(subscriberId: number) {
    const subscriber = this.subscribers.get(subscriberId);

    if (!subscriber) {
      return;
    }

    try {
      const active = await this.auth.isSessionActive(subscriber.sessionId, subscriber.userId);
      if (!active) {
        this.unsubscribe(subscriberId, true);
        return;
      }
      subscriber.response.write('event: ping\n');
      subscriber.response.write('data: {}\n\n');
    } catch (error) {
      this.logger.warn(
        `SSE ping failed subscriber=${subscriberId} count=${this.subscribers.size} message=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      this.unsubscribe(subscriberId);
    }
  }

  private disconnectRevokedSessions(event: AuthSessionRevocationEvent) {
    for (const [subscriberId, subscriber] of this.subscribers) {
      const matches =
        subscriber.userId === event.userId &&
        (event.scope === 'user' || subscriber.familyId === event.familyId);
      if (matches) this.unsubscribe(subscriberId, true);
    }
  }

  private unsubscribe(subscriberId: number, closeResponse = false) {
    const subscriber = this.subscribers.get(subscriberId);

    if (!subscriber) {
      return;
    }

    clearInterval(subscriber.heartbeat);
    this.subscribers.delete(subscriberId);
    if (closeResponse && !subscriber.response.writableEnded) subscriber.response.end();
    this.logger.log(`SSE disconnected subscriber=${subscriberId} count=${this.subscribers.size}`);
  }
}
