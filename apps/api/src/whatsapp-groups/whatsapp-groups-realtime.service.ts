import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from '../auth/auth.service';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import {
  AuthSessionEventsService,
  type AuthSessionRevocationEvent,
} from '../auth/auth-session-events.service';
import { WhatsAppGroupConnectionScopeService } from './whatsapp-group-connection-scope.service';
import { WhatsAppGroupScopeEventsService } from './whatsapp-group-scope-events.service';

export type WhatsAppGroupsRealtimeEvent = {
  type:
    | 'group.message.created'
    | 'group.message.updated'
    | 'group.read.updated'
    | 'group.retention.updated';
  groupId: string;
  connectionId: string;
  messageId?: string;
  direction?: 'INBOUND' | 'OUTBOUND';
  occurredAt: string;
};

type Subscriber = {
  id: number;
  response: Response;
  heartbeat: NodeJS.Timeout;
  familyId: string;
  sessionId: string;
  userId: string;
  connectionId: string;
};

@Injectable()
export class WhatsAppGroupsRealtimeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WhatsAppGroupsRealtimeService.name);
  private readonly subscribers = new Map<number, Subscriber>();
  private nextId = 1;
  private unsubscribeRevocations: (() => void) | null = null;
  private unsubscribeScope: (() => void) | null = null;

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AuthSessionEventsService) private readonly sessionEvents: AuthSessionEventsService,
    @Inject(WhatsAppGroupConnectionScopeService)
    private readonly connectionScope: WhatsAppGroupConnectionScopeService,
    @Inject(WhatsAppGroupScopeEventsService)
    private readonly scopeEvents: WhatsAppGroupScopeEventsService,
  ) {}

  onModuleInit() {
    this.unsubscribeRevocations = this.sessionEvents.subscribe((event) =>
      this.disconnectRevoked(event),
    );
    this.unsubscribeScope = this.scopeEvents.subscribe((event) => {
      if (!event.authorized) this.disconnectConnection(event.connectionId);
    });
  }

  async subscribe(
    request: Request,
    response: Response,
    user: AuthenticatedUser,
    connectionId: string,
  ) {
    await this.connectionScope.assertAuthorized(connectionId);
    const id = this.nextId++;
    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders?.();
    response.write('retry: 5000\n\n');
    const heartbeat = setInterval(() => void this.ping(id), 25_000);
    this.subscribers.set(id, {
      id,
      response,
      heartbeat,
      familyId: user.sessionFamilyId,
      sessionId: user.sessionId,
      userId: user.id,
      connectionId,
    });
    const close = () => this.unsubscribe(id);
    request.on('close', close);
    request.on('aborted', close);
    response.on('close', close);
  }

  emit(event: WhatsAppGroupsRealtimeEvent) {
    void this.deliver(event).catch(() => this.disconnectConnection(event.connectionId));
  }

  onModuleDestroy() {
    this.unsubscribeRevocations?.();
    this.unsubscribeScope?.();
    for (const id of [...this.subscribers.keys()]) this.unsubscribe(id, true);
  }

  private async ping(id: number) {
    const subscriber = this.subscribers.get(id);
    if (!subscriber) return;
    try {
      if (!(await this.auth.isSessionActive(subscriber.sessionId, subscriber.userId)))
        return this.unsubscribe(id, true);
      if (!(await this.connectionScope.isAuthorized(subscriber.connectionId)))
        return this.unsubscribe(id, true);
      subscriber.response.write('event: ping\ndata: {}\n\n');
    } catch {
      this.unsubscribe(id, true);
    }
  }

  private write(id: number, name: string, event: WhatsAppGroupsRealtimeEvent) {
    const subscriber = this.subscribers.get(id);
    if (!subscriber) return;
    try {
      subscriber.response.write(`event: ${name}\ndata: ${JSON.stringify(event)}\n\n`);
    } catch {
      this.logger.warn(`Group SSE write failed subscriber=${id}`);
      this.unsubscribe(id);
    }
  }

  private disconnectRevoked(event: AuthSessionRevocationEvent) {
    for (const [id, subscriber] of this.subscribers) {
      const matches =
        subscriber.userId === event.userId &&
        (event.scope === 'user' || subscriber.familyId === event.familyId);
      if (matches) this.unsubscribe(id, true);
    }
  }

  private async deliver(event: WhatsAppGroupsRealtimeEvent) {
    if (!(await this.connectionScope.isAuthorized(event.connectionId))) {
      this.disconnectConnection(event.connectionId);
      return;
    }
    for (const [id, subscriber] of this.subscribers) {
      if (subscriber.connectionId === event.connectionId) this.write(id, event.type, event);
    }
  }

  private disconnectConnection(connectionId: string) {
    for (const [id, subscriber] of this.subscribers) {
      if (subscriber.connectionId === connectionId) this.unsubscribe(id, true);
    }
  }

  private unsubscribe(id: number, close = false) {
    const subscriber = this.subscribers.get(id);
    if (!subscriber) return;
    clearInterval(subscriber.heartbeat);
    this.subscribers.delete(id);
    if (close && !subscriber.response.writableEnded) subscriber.response.end();
  }
}
